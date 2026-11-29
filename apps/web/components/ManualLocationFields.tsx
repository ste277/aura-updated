'use client';

// AURA-LOCATION-01 (63012) -- the manual location entry fields (place name,
// latitude, longitude, searchable time zone), extracted from
// LocationPicker.tsx's custom form so the current-location picker and the
// birthplace field (BirthplaceField.tsx) share one implementation. Purely
// presentational and controlled: it never fetches, saves or submits --
// each caller decides what "use this place" means.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatCoordinateDirectional } from '../lib/cities';
import { searchTimezones, type TimezoneOption } from '../lib/timezone';
import { validateManualLocation, type ManualLocationDraft, type ManualLocationFieldName } from '../lib/locationEntry';

export function LocationField({
  label,
  error,
  helper,
  success,
  children,
}: {
  label: string;
  error?: string | null;
  helper?: string;
  success?: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--as-text-secondary, var(--as-text))' }}>{label}</span>
      {children}
      {error ? (
        <span style={{ fontSize: 11, color: 'var(--as-danger, var(--as-rahu))' }}>{error}</span>
      ) : success ? (
        <span style={{ fontSize: 11, color: 'var(--as-positive, var(--as-abhijit))' }}>{success}</span>
      ) : helper ? (
        <span style={{ fontSize: 11, color: 'var(--as-text-muted)' }}>{helper}</span>
      ) : null}
    </label>
  );
}

export function locationInputStyle(hasError: boolean): React.CSSProperties {
  return {
    fontFamily: 'var(--as-font-body)',
    fontSize: 13,
    padding: '8px 10px',
    borderRadius: 6,
    border: `1px solid ${hasError ? 'var(--as-danger, var(--as-rahu))' : 'var(--as-border)'}`,
    background: 'var(--as-surface)',
    color: 'var(--as-text)',
    width: '100%',
    boxSizing: 'border-box',
  };
}

/** Keeps Enter inside an embedding form's field from submitting that form. */
export function preventEnterSubmit(e: React.KeyboardEvent<HTMLInputElement>) {
  if (e.key === 'Enter') e.preventDefault();
}

/**
 * A free-text IANA time-zone input with city-name suggestions
 * (lib/timezone.ts searchTimezones). Controlled: `value` is whatever is
 * typed; validity is the caller's to judge (validateManualLocation or
 * isValidIanaTimezone).
 */
export function TimezoneSearchInput({
  label = 'Time zone',
  value,
  onChange,
  onBlur,
  error,
  inputId,
  embedded = false,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string | null;
  inputId?: string;
  /** Inside another form: Enter must not submit that form. */
  embedded?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const fieldRef = useRef<HTMLDivElement>(null);

  // Close the suggestion menu on an outside click.
  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (fieldRef.current && !fieldRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [menuOpen]);

  const suggestions: TimezoneOption[] = useMemo(() => (menuOpen ? searchTimezones(value) : []), [value, menuOpen]);
  const selectedInfo = useMemo(() => {
    const trimmed = value.trim();
    if (!trimmed || error) return undefined;
    return searchTimezones(trimmed, 1).find((t) => t.id.toLowerCase() === trimmed.toLowerCase());
  }, [value, error]);

  return (
    <div ref={fieldRef} style={{ position: 'relative' }}>
      <LocationField
        label={label}
        error={error}
        helper={!error ? 'Search a city, e.g. Kolkata or Dubai — or type an IANA name like Asia/Kolkata' : undefined}
        success={!error && selectedInfo ? `${selectedInfo.label} · ${selectedInfo.offsetLabel}` : undefined}
      >
        <input
          id={inputId}
          required={!embedded}
          placeholder="Asia/Kolkata"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setMenuOpen(true);
          }}
          onFocus={() => setMenuOpen(true)}
          onBlur={onBlur}
          onKeyDown={embedded ? preventEnterSubmit : undefined}
          style={locationInputStyle(Boolean(error))}
          autoComplete="off"
        />
      </LocationField>
      {menuOpen && suggestions.length > 0 && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            right: 0,
            zIndex: 20,
            marginTop: 2,
            background: 'var(--as-surface)',
            border: '1px solid var(--as-border)',
            borderRadius: 8,
            overflow: 'hidden',
            boxShadow: '0 8px 20px rgba(0,0,0,0.35)',
          }}
        >
          {suggestions.map((tz) => (
            <button
              key={tz.id}
              type="button"
              onClick={() => {
                onChange(tz.id);
                onBlur?.();
                setMenuOpen(false);
              }}
              style={{
                display: 'block',
                width: '100%',
                minHeight: 44,
                textAlign: 'left',
                padding: '8px 10px',
                background: 'transparent',
                border: 'none',
                borderBottom: '1px solid var(--as-border-subtle, var(--as-border))',
                cursor: 'pointer',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--as-text)' }}>{tz.id}</div>
              <div style={{ fontSize: 11, color: 'var(--as-text-muted)' }}>
                {tz.label} · {tz.offsetLabel}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Place name + coordinates + time zone. Errors show once a field was
 * touched or the caller marked a submit attempt -- the same rule
 * LocationPicker's custom form always used.
 */
export function ManualLocationFields({
  draft,
  onDraftChange,
  touched,
  onTouched,
  submitAttempted,
  nameLabel = 'Location name',
  embedded = false,
}: {
  draft: ManualLocationDraft;
  onDraftChange: (next: ManualLocationDraft) => void;
  touched: Record<ManualLocationFieldName, boolean>;
  onTouched: (field: ManualLocationFieldName) => void;
  submitAttempted: boolean;
  nameLabel?: string;
  /** Inside another form (BirthplaceField): Enter must not submit that form. */
  embedded?: boolean;
}) {
  const validation = useMemo(() => validateManualLocation(draft), [draft]);
  const shown = (field: ManualLocationFieldName) => ((touched[field] || submitAttempted) && validation.errors[field] ? validation.errors[field] : null);
  const shownCityNameError = shown('cityName');
  const shownLatitudeError = shown('latitude');
  const shownLongitudeError = shown('longitude');
  const shownTimezoneError = shown('timezone');
  const { parsedLatitude, parsedLongitude } = validation;

  return (
    <>
      <LocationField label={nameLabel} error={shownCityNameError}>
        <input
          required={!embedded}
          placeholder="e.g. Kollam"
          value={draft.cityName}
          onChange={(e) => onDraftChange({ ...draft, cityName: e.target.value })}
          onBlur={() => onTouched('cityName')}
          onKeyDown={embedded ? preventEnterSubmit : undefined}
          style={locationInputStyle(Boolean(shownCityNameError))}
        />
      </LocationField>

      <div>
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--as-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>
          Coordinates
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <LocationField
              label="Latitude"
              error={shownLatitudeError}
              helper={!shownLatitudeError ? 'Example: 8.8932 or 8.8932 N' : undefined}
              success={!shownLatitudeError && parsedLatitude !== null ? `= ${formatCoordinateDirectional(parsedLatitude, 'lat')}` : undefined}
            >
              <input
                required={!embedded}
                inputMode="decimal"
                placeholder="8.8932"
                value={draft.latitude}
                onChange={(e) => onDraftChange({ ...draft, latitude: e.target.value })}
                onBlur={() => onTouched('latitude')}
                onKeyDown={embedded ? preventEnterSubmit : undefined}
                style={locationInputStyle(Boolean(shownLatitudeError))}
              />
            </LocationField>
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <LocationField
              label="Longitude"
              error={shownLongitudeError}
              helper={!shownLongitudeError ? 'Example: 76.6141 or 76.6141 E' : undefined}
              success={!shownLongitudeError && parsedLongitude !== null ? `= ${formatCoordinateDirectional(parsedLongitude, 'lng')}` : undefined}
            >
              <input
                required={!embedded}
                inputMode="decimal"
                placeholder="76.6141"
                value={draft.longitude}
                onChange={(e) => onDraftChange({ ...draft, longitude: e.target.value })}
                onBlur={() => onTouched('longitude')}
                onKeyDown={embedded ? preventEnterSubmit : undefined}
                style={locationInputStyle(Boolean(shownLongitudeError))}
              />
            </LocationField>
          </div>
        </div>
      </div>

      <TimezoneSearchInput value={draft.timezone} onChange={(timezone) => onDraftChange({ ...draft, timezone })} onBlur={() => onTouched('timezone')} error={shownTimezoneError} embedded={embedded} />
    </>
  );
}
