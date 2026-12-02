'use client';

// AURA-LOCATION-01 (63012) -- the shared birthplace field, used by My People
// (PeopleView.tsx PersonForm) and the user's own Birth Profile
// (BirthChartSection.tsx).
//
// It NEVER saves anything. The only requests it makes are read-only
// GETs to /api/location/search (the existing, session-authenticated OpenCage
// route). A place chosen here reaches the parent through
// onPlaceChange, and is persisted only when the parent form is saved.
// It never calls PATCH /api/users/location (the user's current location)
// or POST /api/cities/custom (the user's saved custom places).
//
// Quick choices stay a plain <select>: the parent's own leading options
// (e.g. "No location", "Chennai (saved)"), the built-in cities and the
// user's saved places. Its last option opens search and manual entry for
// anywhere else.

import React, { useEffect, useRef, useState } from 'react';
import { SelectInput, FieldLabel } from './ui';
import { useSessionFetch, useSessionState } from '../lib/sessionOperation';
import { ManualLocationFields, TimezoneSearchInput, locationInputStyle, preventEnterSubmit } from './ManualLocationFields';
import {
  APPROXIMATE_SEARCH_MATCH_MESSAGE,
  EMPTY_MANUAL_LOCATION,
  LATITUDE_OUT_OF_RANGE_MESSAGE,
  isApproximateSearchResult,
  isUsableLocation,
  searchResultDetail,
  validateManualLocation,
  type GeocodeResultDto,
  type ManualLocationDraft,
  type ManualLocationFieldName,
} from '../lib/locationEntry';
import { isValidIanaTimezone } from '../lib/timezone';

/** A birthplace chosen through search or manual entry (not from the quick list). */
export interface BirthplacePlace {
  cityName: string;
  latitude: number;
  longitude: number;
  timezone: string;
  /** "Kerala, India" for a search match. */
  detail?: string;
  /** A low-confidence search match -- disclosed, never presented as exact. */
  approximate?: boolean;
  origin: 'search' | 'manual';
}

/** The select value meaning "the place in `place`". */
export const BIRTHPLACE_CHOSEN_VALUE = '__chosen_place__';
/** The select option that opens search and manual entry (never a value). */
const SEARCH_OR_ADD_VALUE = '__search_or_add__';

const SEARCH_UNAVAILABLE_MESSAGE = "Place search isn't available right now. You can still add the place manually.";
const SEARCH_FAILED_MESSAGE = "Couldn't search right now. Please try again, or add the place manually.";

type SearchState =
  | { status: 'idle' }
  | { status: 'loading'; query: string }
  | { status: 'done'; query: string; results: GeocodeResultDto[] }
  | { status: 'error'; query: string; message: string; unavailable: boolean };

export interface BirthplaceFieldProps {
  /** id of the quick-choice <select> (the label points at it). */
  id: string;
  label: string;
  /** The selected quick option: a leading option's value, a quick city's name, or BIRTHPLACE_CHOSEN_VALUE. */
  value: string;
  onValueChange: (value: string) => void;
  /** Parent-specific options listed first (saved value, "No location"). */
  leadingOptions?: Array<{ value: string; label: string }>;
  /** Built-in and saved places. */
  quickOptions: Array<{ cityName: string }>;
  /** The search/manual choice, shown while value === BIRTHPLACE_CHOSEN_VALUE. */
  place: BirthplacePlace | null;
  onPlaceChange: (place: BirthplacePlace) => void;
  /** Show a time-zone correction control for the chosen place (forms without their own time-zone field). */
  timezoneEditable?: boolean;
  /** Shown under a chosen place when the time zone is corrected elsewhere in the form. */
  timezoneHint?: string;
  disabled?: boolean;
}

export function BirthplaceField({ id, label, value, onValueChange, leadingOptions = [], quickOptions, place, onPlaceChange, timezoneEditable = false, timezoneHint, disabled }: BirthplaceFieldProps) {
  // AURA-AUTH-SESSION-01-I2-R9: this component's requests and state are bound to its originating session operation
  // (the debounced search is the same class as the 39272 Location Picker finding).
  const apiFetch = useSessionFetch();
  const [panel, setPanel] = useSessionState<null | 'search' | 'manual'>(null);
  const [pickError, setPickError] = useSessionState<string | null>(null);
  // The time-zone correction shows its error only once the field was left (like the manual fields).
  const [timezoneTouched, setTimezoneTouched] = useSessionState(false);

  // ---- search (read-only) ----
  const [query, setQuery] = useSessionState('');
  const [search, setSearch] = useSessionState<SearchState>({ status: 'idle' });

  useEffect(() => {
    const trimmed = query.trim();
    if (panel !== 'search' || trimmed.length < 2) {
      setSearch({ status: 'idle' });
      return;
    }
    // Every query owns its debounce and request; the cleanup (next query,
    // panel closed or unmount) cancels both, so an older, slower response
    // can never replace a newer one.
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearch({ status: 'loading', query: trimmed });
      try {
        const res = await apiFetch(`/api/location/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal });
        const data = await res.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (res.ok) {
          setSearch({ status: 'done', query: trimmed, results: Array.isArray(data.results) ? data.results : [] });
        } else if (res.status === 503) {
          // No OpenCage key (or the provider is switched off): manual entry still works.
          setSearch({ status: 'error', query: trimmed, message: SEARCH_UNAVAILABLE_MESSAGE, unavailable: true });
        } else {
          setSearch({ status: 'error', query: trimmed, message: typeof data.error === 'string' && data.error ? data.error : SEARCH_FAILED_MESSAGE, unavailable: false });
        }
      } catch {
        if (controller.signal.aborted) return;
        setSearch({ status: 'error', query: trimmed, message: SEARCH_FAILED_MESSAGE, unavailable: false });
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, panel]);

  // ---- manual entry ----
  const [draft, setDraft] = useSessionState<ManualLocationDraft>(EMPTY_MANUAL_LOCATION);
  const [touched, setTouched] = useSessionState<Record<ManualLocationFieldName, boolean>>({ cityName: false, latitude: false, longitude: false, timezone: false });
  const [submitAttempted, setSubmitAttempted] = useSessionState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel) panelRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [panel]);

  function closePanel() {
    setPanel(null);
    setQuery('');
    setSearch({ status: 'idle' });
    setDraft(EMPTY_MANUAL_LOCATION);
    setTouched({ cityName: false, latitude: false, longitude: false, timezone: false });
    setSubmitAttempted(false);
    setPickError(null);
  }

  function choose(next: BirthplacePlace) {
    // The same latitude bound every save path enforces.
    if (!isUsableLocation(next)) {
      setPickError(LATITUDE_OUT_OF_RANGE_MESSAGE);
      return;
    }
    onPlaceChange(next);
    setTimezoneTouched(false);
    closePanel();
  }

  function chooseSearchResult(result: GeocodeResultDto) {
    choose({
      cityName: result.cityName,
      latitude: result.latitude,
      longitude: result.longitude,
      timezone: result.timezone,
      detail: searchResultDetail(result),
      approximate: isApproximateSearchResult(result),
      origin: 'search',
    });
  }

  function chooseManual() {
    setSubmitAttempted(true);
    const v = validateManualLocation(draft);
    if (!v.valid || v.parsedLatitude === null || v.parsedLongitude === null) return;
    choose({ cityName: draft.cityName.trim(), latitude: v.parsedLatitude, longitude: v.parsedLongitude, timezone: draft.timezone.trim(), origin: 'manual' });
  }

  const showChosen = value === BIRTHPLACE_CHOSEN_VALUE && place !== null;
  const timezoneError = showChosen && timezoneEditable && timezoneTouched && !isValidIanaTimezone(place.timezone.trim()) ? 'Choose a valid time zone.' : null;
  const searchCurrent = search.status !== 'idle' && search.query === query.trim();
  const results = searchCurrent && search.status === 'done' ? search.results : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontFamily: 'var(--as-font-body)' }}>
      <div>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <SelectInput
          id={id}
          value={showChosen ? BIRTHPLACE_CHOSEN_VALUE : value}
          disabled={disabled}
          onChange={(e) => {
            const next = e.target.value;
            if (next === SEARCH_OR_ADD_VALUE) {
              setPickError(null);
              setPanel('search');
              return;
            }
            if (next === BIRTHPLACE_CHOSEN_VALUE) return;
            onValueChange(next);
          }}
        >
          {leadingOptions.map((o) => (
            <option key={`lead-${o.value}`} value={o.value}>{o.label}</option>
          ))}
          {showChosen && <option value={BIRTHPLACE_CHOSEN_VALUE}>{place.detail ? `${place.cityName} — ${place.detail}` : place.cityName}</option>}
          {quickOptions.map((c) => (
            <option key={c.cityName} value={c.cityName}>{c.cityName}</option>
          ))}
          <option value={SEARCH_OR_ADD_VALUE}>Search or add another place…</option>
        </SelectInput>
      </div>

      {showChosen && !panel && (
        <div data-testid="birthplace-chosen" style={cardStyle}>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--as-text)' }}>{place.cityName}</div>
          {place.detail && <div style={{ fontSize: 12, color: 'var(--as-text-muted)', marginTop: 2 }}>{place.detail}</div>}
          <div style={{ fontSize: 12, color: 'var(--as-text-muted)', marginTop: 2 }}>
            {place.latitude.toFixed(4)}, {place.longitude.toFixed(4)}
            {!timezoneEditable && <> · Time zone: {place.timezone}</>}
          </div>
          {place.approximate && <div style={{ fontSize: 11, color: 'var(--as-caution, #facc15)', marginTop: 6 }}>{APPROXIMATE_SEARCH_MATCH_MESSAGE}</div>}
          {timezoneEditable ? (
            <div style={{ marginTop: 10 }}>
              <TimezoneSearchInput
                label="Birth time zone"
                inputId={`${id}-timezone`}
                value={place.timezone}
                onChange={(timezone) => onPlaceChange({ ...place, timezone })}
                onBlur={() => setTimezoneTouched(true)}
                error={timezoneError}
                embedded
              />
            </div>
          ) : timezoneHint ? (
            <div style={{ fontSize: 11, color: 'var(--as-text-muted)', marginTop: 6 }}>{timezoneHint}</div>
          ) : null}
          <button type="button" onClick={() => setPanel('search')} disabled={disabled} style={{ ...linkButtonStyle, marginTop: 8 }}>
            Change place
          </button>
        </div>
      )}

      {panel && (
        <div ref={panelRef} data-testid="birthplace-panel" style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {panel === 'search' ? (
            <>
              <div>
                <label htmlFor={`${id}-search`} style={eyebrowStyle}>Search for a place</label>
                <input
                  id={`${id}-search`}
                  type="text"
                  placeholder="Town, village or city, e.g. Kollam, Kerala"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPickError(null);
                  }}
                  onKeyDown={preventEnterSubmit}
                  style={locationInputStyle(false)}
                  autoComplete="off"
                  autoFocus
                />
                {searchCurrent && search.status === 'loading' && <div style={noteStyle}>Searching…</div>}
                {searchCurrent && search.status === 'error' && (
                  <div role={search.unavailable ? 'status' : 'alert'} style={{ ...noteStyle, color: search.unavailable ? 'var(--as-text-muted)' : 'var(--as-danger, var(--as-rahu))' }}>
                    {search.message}
                  </div>
                )}
                {searchCurrent && search.status === 'done' && results.length === 0 && (
                  <div style={noteStyle}>No matches found. Try a different spelling, or add the place manually.</div>
                )}
                {results.length > 0 && (
                  <div role="list" style={{ marginTop: 6, background: 'var(--as-surface)', border: '1px solid var(--as-border)', borderRadius: 8, overflow: 'hidden' }}>
                    {results.map((result, i) => (
                      <button
                        key={`${result.cityName}-${result.latitude}-${result.longitude}-${i}`}
                        type="button"
                        role="listitem"
                        onClick={() => chooseSearchResult(result)}
                        style={{
                          display: 'block',
                          width: '100%',
                          minHeight: 44,
                          textAlign: 'left',
                          padding: '8px 10px',
                          background: 'transparent',
                          border: 'none',
                          borderBottom: i < results.length - 1 ? '1px solid var(--as-border-subtle, var(--as-border))' : 'none',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--as-text)' }}>{result.cityName}</div>
                        <div style={{ fontSize: 11, color: 'var(--as-text-muted)' }}>{searchResultDetail(result)}</div>
                        {isApproximateSearchResult(result) && <div style={{ fontSize: 11, color: 'var(--as-caution, #facc15)' }}>Approximate match</div>}
                      </button>
                    ))}
                  </div>
                )}
                {results.length > 0 && (
                  // OpenCage's free-tier terms require attribution wherever its results are shown.
                  <div style={{ fontSize: 10, color: 'var(--as-text-faint, var(--as-text-muted))', marginTop: 6 }}>
                    Search powered by{' '}
                    <a href="https://opencagedata.com" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>OpenCage</a>{' '}
                    · ©{' '}
                    <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>OpenStreetMap</a>{' '}
                    contributors
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setPickError(null);
                  // Carry what was typed into the place name (never over a name already entered).
                  if (!draft.cityName.trim() && query.trim()) setDraft((d) => ({ ...d, cityName: query.trim() }));
                  setPanel('manual');
                }}
                style={secondaryButtonStyle}
              >
                Add location manually
              </button>
            </>
          ) : (
            <>
              <div style={eyebrowStyle}>Add location manually</div>
              <ManualLocationFields
                draft={draft}
                onDraftChange={setDraft}
                touched={touched}
                onTouched={(field) => setTouched((t) => ({ ...t, [field]: true }))}
                submitAttempted={submitAttempted}
                nameLabel="Place name"
                embedded
              />
              <button type="button" onClick={chooseManual} style={primaryButtonStyle}>
                Use this place
              </button>
              <button type="button" onClick={() => { setPickError(null); setPanel('search'); }} style={linkButtonStyle}>
                Search instead
              </button>
            </>
          )}
          {pickError && <div role="alert" style={{ fontSize: 12, color: 'var(--as-danger, var(--as-rahu))' }}>{pickError}</div>}
          <button type="button" onClick={closePanel} style={secondaryButtonStyle}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  background: 'var(--as-surface-raised)',
  padding: 12,
  borderRadius: 10,
  border: '1px solid var(--as-border)',
};

const eyebrowStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 11,
  fontWeight: 700,
  color: 'var(--as-text-muted)',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  marginBottom: 6,
};

const noteStyle: React.CSSProperties = { fontSize: 11, color: 'var(--as-text-muted)', marginTop: 4 };

const primaryButtonStyle: React.CSSProperties = {
  minHeight: 44,
  padding: '9px 14px',
  borderRadius: 8,
  border: 'none',
  fontSize: 13,
  fontWeight: 700,
  cursor: 'pointer',
  background: 'var(--as-abhijit-dim, #1f4d34)',
  color: 'var(--as-abhijit, #4ade80)',
};

const secondaryButtonStyle: React.CSSProperties = {
  minHeight: 44,
  padding: '9px 14px',
  borderRadius: 8,
  border: '1px solid var(--as-border)',
  background: 'transparent',
  color: 'var(--as-text)',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
};

const linkButtonStyle: React.CSSProperties = {
  alignSelf: 'flex-start',
  minHeight: 32,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'var(--as-gulika, var(--as-text-muted))',
  fontSize: 12,
  fontWeight: 700,
  cursor: 'pointer',
};
