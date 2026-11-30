/**
 * AURA-PANCHANG-EXPLORE-01 PX-1 -- display-only presentation layer for
 * Explore -> Panchang Calendar -> Selected Day.
 *
 * getPanchangForDate() (packages/panchang/src/panchangDay.ts) is shared with
 * ranking (window-ranking, daily-guidance, daily-personal-fit, Muhurtham
 * Finder, Aura Fit via day.windows). PX-1 therefore does NOT change it. This
 * module takes its already-computed PanchangDay and adds presentation-only
 * facts computed by EXISTING primitives:
 *
 *   - solar noon and day length      packages/astronomy computeSolarEphemeris
 *   - Surya / Chandra Rashi          packages/vedic getNatalChart (Lahiri)
 *   - Sankranti on this civil date   packages/vedic findNextSankranti
 *   - Kharmas / Adhika Masa /        Marriage rule pack periodRules +
 *     Chaturmas                      packages/recommendation ceremonialPeriods
 *   - Tara Bala / Chandra Bala /     apps/web/lib/dailyAstroBriefing
 *     Janma Nakshatra                (GOCHAR_MOON_RELATIVE_PARASHARI_V1, DB0)
 *
 * Nothing here is read by ranking, and nothing is written back into the
 * PanchangDay (callers get a separate object). No new astronomy, no new
 * interpretation rule, no new dependency.
 *
 * Evaluation basis (PX-0 decision 1 is NOT yet implemented here): the five
 * limbs in PanchangDay are a LOCAL NOON snapshot. Every instant-based value
 * in this module (Rashis, Kharmas, Adhika, Chaturmas, Tara/Chandra Bala) is
 * evaluated at that same local-noon reference instant so the screen is
 * internally consistent, and `basis` says so explicitly. Sunrise-based day
 * labels and sunrise-to-sunrise transitions are PX-2.
 */
import { computeSolarEphemeris, formatMinutes, SolarNoEventError } from '../../../packages/astronomy/src/ephemeris';
import type { PanchangDay } from '../../../packages/panchang/src/panchangDay';
import { getDatePartsInTimezone, localDateTimeToUTC, resolveTzOffsetMinutes } from '../../../packages/panchang/src/localDate';
import { getNatalChart } from '../../../packages/vedic/src/natalChart';
import { classifySynodicMonthContaining, findNextSankranti } from '../../../packages/vedic/src/lunarCalendar';
import { findChaturmasWindow } from '../../../packages/recommendation/src/ceremonialPeriods';
import { INTENT_RULE_PACKS } from '../../../packages/muhurta/src/muhurtaRulePacks';
import { generateAstroDailyBriefing, GOCHAR_RULE_VERSION } from './dailyAstroBriefing';

const RASHI_NAMES = [
  'Mesha', 'Vrishabha', 'Mithuna', 'Karka', 'Simha', 'Kanya',
  'Tula', 'Vrishchika', 'Dhanu', 'Makara', 'Kumbha', 'Meena',
] as const;

export type ObservancePeriodStatus = 'IN_EFFECT' | 'NOT_IN_EFFECT' | 'UNAVAILABLE';

export interface PanchangCalendarPersonalOk {
  status: 'OK';
  janmaNakshatra: string;
  janmaRashi: string;
  taraBala: { name: string; taraNumber: number; favorable: boolean };
  chandraBala: { transitRashiName: string; houseFromNatalMoon: number; favorable: boolean; ruleVersion: typeof GOCHAR_RULE_VERSION };
  /** The Moon is in the person's own Janma Nakshatra at the reference instant. */
  isJanmaNakshatraDay: boolean;
  /** Non-null when the Moon's Nakshatra changes later on this civil date. */
  nakshatraChangeLaterToday: { fromNakshatra: string; toNakshatra: string; at: string } | null;
}

export type PanchangCalendarPersonal =
  | PanchangCalendarPersonalOk
  | { status: 'NO_BIRTH_PROFILE' }
  | { status: 'INVALID_BIRTH_PROFILE' }
  | { status: 'UNAVAILABLE' };

export interface PanchangCalendarDay {
  basis: {
    /** The instant the five limbs, Rashis, periods and personal values were evaluated at. */
    referenceInstant: string;
    convention: 'LOCAL_NOON_SNAPSHOT';
    ayanamsa: 'LAHIRI';
  };
  location: { cityName: string | null; latitude: number; longitude: number; timezone: string };
  /** `solarNoon` is displayed as "Daylight midpoint": the NOAA value used
   * here is the midpoint between sunrise and sunset (field name unchanged). */
  solar: { solarNoon: string; dayLengthMinutes: number };
  rashi: { sun: string; moon: string };
  /** Present only when the Sun enters a new sidereal Rashi during this civil date. */
  sankranti: { at: string; rashi: string } | null;
  observances: {
    kharmas: ObservancePeriodStatus;
    adhikaMasa: ObservancePeriodStatus;
    chaturmas: ObservancePeriodStatus;
  };
  personal: PanchangCalendarPersonal;
}

export interface BirthProfileInput {
  birthDate: string | null;
  birthTime: string | null;
  birthTimezone: string | null;
  birthLatitude?: number | null;
  birthLongitude?: number | null;
}

export interface BuildPanchangCalendarDayParams {
  day: PanchangDay;
  cityName?: string | null;
  birth?: BirthProfileInput | null;
}

/** Kharmas Rashis come from the existing, sourced Marriage rule pack
 * (Dhanu/Meena, Dharma Sindhu Ch.3) -- read, never re-declared here. */
const KHARMAS_RASHI_INDICES: readonly number[] = INTENT_RULE_PACKS.MARRIAGE?.periodRules?.kharmasRashiIndices ?? [];

function solarExtras(day: PanchangDay): PanchangCalendarDay['solar'] {
  const { latitude, longitude, timezone } = day.location;
  const [year, month, dom] = day.date.split('-').map(Number);
  const tzOffsetMinutes = resolveTzOffsetMinutes(timezone, localDateTimeToUTC(day.date, '12:00', timezone));
  // Same call, same inputs as getPanchangForDate -- so solar noon and day
  // length are exactly the values Abhijit and the eighths were built from.
  const solar = computeSolarEphemeris({ year, month, day: dom, latitude, longitude, tzOffsetMinutes });
  return {
    solarNoon: localDateTimeToUTC(day.date, formatMinutes(solar.solarNoonMinutes), timezone).toISOString(),
    dayLengthMinutes: Math.round(solar.daylightMinutes),
  };
}

function sankrantiOnCivilDate(day: PanchangDay, referenceInstant: Date): PanchangCalendarDay['sankranti'] {
  // 14h before local noon is always before local midnight (offset shifts are
  // at most a couple of hours), and Sankrantis are ~30 days apart, so the
  // first one after that point is the only candidate for this civil date.
  try {
    const next = findNextSankranti(new Date(referenceInstant.getTime() - 14 * 3_600_000));
    if (getDatePartsInTimezone(day.location.timezone, next.instant).dateStr !== day.date) return null;
    return { at: next.instant.toISOString(), rashi: RASHI_NAMES[next.rashiIndex] };
  } catch {
    return null;
  }
}

function chaturmasStatus(day: PanchangDay, referenceInstant: Date): ObservancePeriodStatus {
  try {
    const window = findChaturmasWindow(referenceInstant, day.location);
    const t = referenceInstant.getTime();
    return t >= window.start.getTime() && t < window.end.getTime() ? 'IN_EFFECT' : 'NOT_IN_EFFECT';
  } catch (err) {
    // Same containment as spanOverlapsProhibitedPeriod: only a legitimate
    // polar no-event is "unavailable"; anything else is a real bug.
    if (err instanceof SolarNoEventError) return 'UNAVAILABLE';
    throw err;
  }
}

function adhikaStatus(referenceInstant: Date): ObservancePeriodStatus {
  try {
    const month = classifySynodicMonthContaining(referenceInstant);
    if (month.classification === 'ADHIKA') return 'IN_EFFECT';
    if (month.classification === 'NORMAL') return 'NOT_IN_EFFECT';
    // KSHAYA_OR_UNSUPPORTED -- never folded into either answer.
    return 'UNAVAILABLE';
  } catch {
    return 'UNAVAILABLE';
  }
}

function personalFor(day: PanchangDay, birth: BirthProfileInput | null | undefined): PanchangCalendarPersonal {
  if (!birth || !birth.birthDate || !birth.birthTime || !birth.birthTimezone) return { status: 'NO_BIRTH_PROFILE' };
  const result = generateAstroDailyBriefing({
    birthDate: birth.birthDate,
    birthTime: birth.birthTime,
    birthTimezone: birth.birthTimezone,
    birthLatitude: birth.birthLatitude,
    birthLongitude: birth.birthLongitude,
    localDate: day.date,
    timezone: day.location.timezone,
    currentLatitude: day.location.latitude,
    currentLongitude: day.location.longitude,
  });
  if (result.status === 'OK') {
    const b = result.briefing;
    const change = b.nakshatraTransitionWithinLocalDay;
    return {
      status: 'OK',
      janmaNakshatra: b.natalNakshatra,
      janmaRashi: b.natalMoonSign,
      taraBala: { name: b.taraBala.name, taraNumber: b.taraBala.taraNumber, favorable: b.taraBala.favorable },
      chandraBala: { ...b.chandraBala },
      isJanmaNakshatraDay: b.taraBala.todayNakshatraName === b.natalNakshatra,
      nakshatraChangeLaterToday: change ? { fromNakshatra: change.fromNakshatra, toNakshatra: change.toNakshatra, at: change.transitionAtUTC } : null,
    };
  }
  if (result.status === 'UNAVAILABLE') {
    return result.reason === 'INCOMPLETE_BIRTH_PROFILE' ? { status: 'NO_BIRTH_PROFILE' } : { status: 'INVALID_BIRTH_PROFILE' };
  }
  return { status: 'UNAVAILABLE' };
}

/**
 * Builds the display-only extras for one selected day. Pure apart from the
 * astronomy it calls; never mutates `day`.
 */
export function buildPanchangCalendarDay({ day, cityName, birth }: BuildPanchangCalendarDayParams): PanchangCalendarDay {
  // getPanchangForDate's own default reference instant (local noon).
  const referenceInstant = localDateTimeToUTC(day.date, '12:00', day.location.timezone);

  const chart = getNatalChart(referenceInstant);
  const sun = chart.find((g) => g.graha === 'Sun')!;
  const moon = chart.find((g) => g.graha === 'Moon')!;

  return {
    basis: { referenceInstant: referenceInstant.toISOString(), convention: 'LOCAL_NOON_SNAPSHOT', ayanamsa: 'LAHIRI' },
    location: { cityName: cityName?.trim() ? cityName.trim() : null, ...day.location },
    solar: solarExtras(day),
    rashi: { sun: sun.rashiName, moon: moon.rashiName },
    sankranti: sankrantiOnCivilDate(day, referenceInstant),
    observances: {
      kharmas: KHARMAS_RASHI_INDICES.includes(sun.rashiIndex) ? 'IN_EFFECT' : 'NOT_IN_EFFECT',
      adhikaMasa: adhikaStatus(referenceInstant),
      chaturmas: chaturmasStatus(day, referenceInstant),
    },
    personal: personalFor(day, birth),
  };
}

/** The stored birthDate is a UTC-midnight surrogate for the civil date
 * (apps/web/lib/birthDate.ts) -- read back from the UTC date part. */
export function civilBirthDateString(value: Date | string): string {
  if (typeof value === 'string') return value.split('T')[0];
  return value.toISOString().slice(0, 10);
}
