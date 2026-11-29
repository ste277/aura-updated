// AURA-LOCATION-01 (63012) -- the pure, shared parts of choosing a place,
// extracted from components/LocationPicker.tsx so the current-location
// picker and the birthplace field (components/BirthplaceField.tsx) validate
// and disclose places identically. Nothing here reads or writes anything:
// no fetch, no storage, no current-location or birth-location field.

import { parseCoordinate, MIN_VALID_LATITUDE, MAX_VALID_LATITUDE, MIN_VALID_LONGITUDE, MAX_VALID_LONGITUDE, isValidCustomLocation } from './cities';
import { isValidIanaTimezone } from './timezone';

/** Mirrors lib/geocoding.ts's own GeocodeResult shape (never imported
 * directly -- that module is server-only; this is the normalized JSON
 * shape the two /api/location/* routes return). */
export interface GeocodeResultDto {
  displayName: string;
  cityName: string;
  region?: string;
  country?: string;
  latitude: number;
  longitude: number;
  timezone: string;
  confidence?: number;
}

/** OpenCage confidence is 1-10; below this, the result is disclosed as
 * approximate rather than presented as exact (ticket section B: "Accuracy
 * disclosure where appropriate"). */
export const LOW_CONFIDENCE_THRESHOLD = 5;

/** The disclosure shown for a low-confidence search match. */
export const APPROXIMATE_SEARCH_MATCH_MESSAGE = 'This match is approximate -- double check it looks right.';

/** A search result without a confidence score is treated as exact, as LocationPicker always has. */
export function isApproximateSearchResult(result: Pick<GeocodeResultDto, 'confidence'>): boolean {
  return (result.confidence ?? 10) < LOW_CONFIDENCE_THRESHOLD;
}

/** "Kerala, India", falling back to the provider's full string. */
export function searchResultDetail(result: Pick<GeocodeResultDto, 'region' | 'country' | 'displayName'>): string {
  return [result.region, result.country].filter(Boolean).join(', ') || result.displayName;
}

/** The same bound every save path enforces (lib/cities.ts isValidCustomLocation). */
export function isUsableLocation(place: { latitude: number; longitude: number; timezone: string }): boolean {
  return isValidCustomLocation(place);
}

export const LATITUDE_OUT_OF_RANGE_MESSAGE = `Aura can only use places between latitude ${MIN_VALID_LATITUDE} and ${MAX_VALID_LATITUDE}. Choose a place closer to the equator.`;

// ---- Manual entry ----

export interface ManualLocationDraft {
  cityName: string;
  latitude: string;
  longitude: string;
  timezone: string;
}

export type ManualLocationFieldName = keyof ManualLocationDraft;

export const EMPTY_MANUAL_LOCATION: ManualLocationDraft = { cityName: '', latitude: '', longitude: '', timezone: '' };

export interface ManualLocationValidation {
  parsedLatitude: number | null;
  parsedLongitude: number | null;
  timezoneValid: boolean;
  errors: Record<ManualLocationFieldName, string | null>;
  valid: boolean;
}

/**
 * Format-then-range validation of a typed location (moved verbatim from
 * LocationPicker's custom form): a format error and a range error get
 * different messages, and the latitude bound is the real Panchang bound
 * (lib/cities.ts), not a generic -90..90.
 */
export function validateManualLocation(draft: ManualLocationDraft): ManualLocationValidation {
  const parsedLatitude = parseCoordinate(draft.latitude, 'lat');
  const parsedLongitude = parseCoordinate(draft.longitude, 'lng');
  const timezoneValid = isValidIanaTimezone(draft.timezone.trim());

  const cityName = !draft.cityName.trim() ? 'Enter a location name.' : null;
  const latitude =
    !draft.latitude.trim()
      ? 'Enter a latitude.'
      : parsedLatitude === null
      ? 'Use a decimal latitude, e.g. 8.8932 or 8.8932 N.'
      : parsedLatitude < MIN_VALID_LATITUDE || parsedLatitude > MAX_VALID_LATITUDE
      ? `Latitude must be between ${MIN_VALID_LATITUDE} and ${MAX_VALID_LATITUDE}.`
      : null;
  const longitude =
    !draft.longitude.trim()
      ? 'Enter a longitude.'
      : parsedLongitude === null
      ? 'Use a decimal longitude, e.g. 76.6141 or 76.6141 E.'
      : parsedLongitude < MIN_VALID_LONGITUDE || parsedLongitude > MAX_VALID_LONGITUDE
      ? `Longitude must be between ${MIN_VALID_LONGITUDE} and ${MAX_VALID_LONGITUDE}.`
      : null;
  const timezone = !draft.timezone.trim() ? 'Enter a time zone.' : !timezoneValid ? 'Choose a valid time zone.' : null;

  const errors = { cityName, latitude, longitude, timezone };
  return { parsedLatitude, parsedLongitude, timezoneValid, errors, valid: !cityName && !latitude && !longitude && !timezone };
}
