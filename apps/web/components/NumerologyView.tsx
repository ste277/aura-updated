'use client';

/**
 * AURA-NUM-03-I1 -- personal numerology profile (calculation only).
 *
 * - All numbers come from packages/numerology (NUM-02 engine via
 *   buildNumerologyProfile). This view never does its own arithmetic.
 * - Privacy: the name and birth date live in component state only. They are
 *   not saved, not sent to any API, not logged and not put in analytics.
 *   Spell-check and autofill are off on the name fields so the browser does
 *   not send the text to a spelling service.
 * - Traditions stay separate (G1): Indian/Chaldean first, Pythagorean as a
 *   labelled separate method, then the modern personal cycles and Lo Shu grid.
 * - No interpretation text: only neutral "how this was calculated" copy.
 * - Launch gate: hidden in production until the numerology content review
 *   status is APPROVED (packages/numerology/src/review-status.json).
 *
 * R1 (independent review): strict numeric input (no coercion or truncation),
 * results cleared whenever an input changes, future birth dates rejected
 * against the user's local date, visible labels are the accessible names,
 * one always-mounted status region, responsive date row down to 320px,
 * traces for the nine-year cycle and Lo Shu grid, Aura's sans-serif
 * typography, and plain-language notes instead of raw engine messages.
 *
 * I2 (53017): the calculation results become a personal reading
 * (NumerologyReading). Descriptions come only from a gated interpretation
 * catalog: in every build that is the generated production module
 * (PUBLISHED_INTERPRETATIONS, empty until entries are approved). Outside
 * production, `?numerologyPreview=synthetic` swaps in SYNTHETIC placeholder
 * fixtures for layout review; that branch is compiled out of production
 * builds. The I1 calculation cards stay available under "How each number
 * was calculated".
 */
import React, { useEffect, useMemo, useState } from 'react';
import reviewStatus from '../../../packages/numerology/src/review-status.json';
import {
  buildNumerologyProfile,
  calendarDateInTimeZone,
  METHOD_DESCRIPTIONS,
  LO_SHU_LAYOUT,
  type NumerologyProfile,
  type ProfileNameLabel,
  type ProfileSection,
  type SectionError,
  type ReducedNumerologyResult,
  type CalculationStep,
  type ValidationWarning,
  type MethodId,
  type GregorianDate,
  type InterpretationCatalog,
  createInterpretationCatalog,
  PUBLISHED_INTERPRETATIONS,
  PUBLISHED_CONTENT_VERSION,
} from '../../../packages/numerology/src';
import { buildReadingModel, usableNameIndexes } from '../lib/numerologyReading';
import { NumerologyReading } from './NumerologyReading';
import * as theme from './theme';
import { spacing, typography } from './theme';
import { PageHeader, PrimaryButton, SurfaceCard } from './ui';
import { StyleColourPanel } from './StyleColourPanel';

export const NUMEROLOGY_CONTENT_REVIEW: { status: string } = reviewStatus;

/** The production catalog: generated, gate-checked content only (re-checked here, mode PUBLISHED). */
export const PUBLISHED_NUMEROLOGY_CATALOG: InterpretationCatalog = createInterpretationCatalog(PUBLISHED_INTERPRETATIONS, {
  version: PUBLISHED_CONTENT_VERSION,
  mode: 'PUBLISHED',
});

/** Same launch-gate shape as isPalmistryAvailable: one pure function over two values. */
export function isNumerologyAvailable(
  status: string = NUMEROLOGY_CONTENT_REVIEW.status,
  nodeEnv: string | undefined = process.env.NODE_ENV
): boolean {
  return status === 'APPROVED' || nodeEnv !== 'production';
}

export const NUMEROLOGY_EXPLORE_CARD: { kicker: string; actionLabel: string; description: string; footer: string } = {
  kicker: 'Numerology',
  actionLabel: 'Calculate your numbers',
  description: 'See your birth, destiny and name numbers, calculated with the Indian (Chaldean) and Pythagorean methods.',
  footer: 'Calculations only · nothing is saved',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const NAME_LABELS: Record<ProfileNameLabel, string> = {
  BIRTH_NAME: 'Birth name',
  EVERYDAY_NAME: 'Everyday name',
  OTHER_NAME: 'Other spelling',
};

function isIndicCodePoint(cp: number): boolean {
  return cp >= 0x0900 && cp <= 0x0dff;
}
function isCombiningMark(cp: number): boolean {
  return (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe20 && cp <= 0xfe2f);
}
function isInvisibleOrControl(cp: number): boolean {
  return /\p{Cc}|\p{Cf}/u.test(String.fromCodePoint(cp));
}
function isSpaceLike(cp: number): boolean {
  return /\s/.test(String.fromCodePoint(cp)) || cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0x2060 || cp === 0xfeff;
}

/** Maps NUM-02 error codes to plain user copy. Nothing is silently dropped. */
export function numerologyErrorMessage(error: SectionError, field: 'birthDate' | 'name'): string {
  switch (error.code) {
    case 'EMPTY_INPUT':
      return field === 'name' ? 'Enter a name.' : 'Enter your birth date.';
    case 'INPUT_TOO_LONG':
      return 'Names can be up to 200 characters.';
    case 'YEAR_OUT_OF_RANGE':
      return 'Enter a year between 1583 and 9999.';
    case 'INVALID_DATE':
      return "That date doesn't exist on the calendar. Check the day, month and year.";
    case 'INVALID_NAME_STRUCTURE':
      return "Check the hyphens and apostrophes: they can't begin or end a part of the name, or appear next to each other.";
    case 'UNSUPPORTED_CHARACTER': {
      const cp = typeof error.details?.codePoint === 'number' ? error.details.codePoint : undefined;
      if (cp !== undefined && isIndicCodePoint(cp)) {
        return 'Names in Malayalam, Tamil, Hindi or other scripts need to be typed in English (Roman) letters, the way you usually spell them.';
      }
      let what: string;
      if (cp === undefined) what = 'This name has a character that can’t be used.';
      else if (isCombiningMark(cp)) what = 'This name has an accent mark that can’t be used.';
      else if (isSpaceLike(cp)) what = 'This name has a special space character that can’t be used. Use ordinary spaces.';
      else if (isInvisibleOrControl(cp)) what = `This name has an invisible character (U+${cp.toString(16).toUpperCase().padStart(4, '0')}) that can’t be used.`;
      else what = `“${String.fromCodePoint(cp)}” can't be used.`;
      return `${what} Use English letters A–Z (for example, write José as Jose). Spaces, hyphens and apostrophes are fine.`;
    }
    default:
      return field === 'name' ? 'This name can’t be used.' : 'This date can’t be used.';
  }
}

/** Plain-language versions of the engine's validation notes (the engine's own message is kept as a fallback). */
export function numerologyNoteText(w: ValidationWarning): string | null {
  switch (w.code) {
    case 'WHITESPACE_TRIMMED':
    case 'WHITESPACE_COLLAPSED':
    case 'SEPARATORS_SKIPPED':
      return null; // Spacing is visible in the normalized name shown on the card.
    case 'TYPOGRAPHIC_APOSTROPHE_NORMALIZED':
      return 'A curly apostrophe (’) was read as a straight one.';
    case 'HYPHEN_SKIPPED':
      return 'Hyphens join parts of a name and are not counted as letters.';
    case 'APOSTROPHE_SKIPPED':
      return 'Apostrophes are not counted as letters.';
    case 'NO_VOWELS':
      return 'This name has no A, E, I, O or U, so the vowel total is 0. (Y counts as a consonant in this method.)';
    case 'NO_CONSONANTS':
      return 'This name has only vowels, so the consonant total is 0.';
    case 'YEAR_BEFORE_BIRTH':
      return 'Some years shown are before the birth year. The same arithmetic is still applied.';
    case 'DATE_BEFORE_BIRTH':
      return 'This date is before the birth date. The same arithmetic is still applied.';
    default:
      return w.message;
  }
}

/** F1: strict, whole-field numeric checks. Surrounding spaces are ignored; nothing else is coerced. */
export function validateDateFields(day: string, month: string, year: string): { ok: true; date: GregorianDate } | { ok: false; message: string } | { ok: 'empty' } {
  const d = day.trim();
  const m = month.trim();
  const y = year.trim();
  const filled = [d, m, y].filter((v) => v !== '').length;
  if (filled === 0) return { ok: 'empty' };
  if (filled < 3) return { ok: false, message: 'Enter the day, month and year of your birth date.' };
  if (!/^\d{1,2}$/.test(d)) return { ok: false, message: 'Enter the day as a number from 1 to 31, using digits only.' };
  if (!/^\d{4}$/.test(y)) return { ok: false, message: 'Enter the year as four digits, for example 1988.' };
  if (!/^(?:[1-9]|1[0-2])$/.test(m)) return { ok: false, message: 'Choose a month.' };
  return { ok: true, date: { year: Number(y), month: Number(m), day: Number(d) } };
}

function compareDates(a: GregorianDate, b: GregorianDate): number {
  return (a.year - b.year) * 10000 + (a.month - b.month) * 100 + (a.day - b.day);
}

function formatDate(d: GregorianDate): string {
  return `${d.day} ${MONTHS[d.month - 1]} ${d.year}`;
}

interface NameField {
  label: ProfileNameLabel;
  value: string;
}

export interface NumerologyViewProps {
  onBack: () => void;
  /** The user's IANA time zone; "today" for personal cycles is taken in this zone. */
  timezone: string;
  /** Test seam: the current instant. Defaults to the real clock at calculation time. */
  now?: () => Date;
  /** Only namespaces this device's style-line preference (lib/styleLineViewState); never sent anywhere. */
  userId?: string;
  /** Test seam: the interpretation catalog. Defaults to the published (gated) catalog. */
  catalog?: InterpretationCatalog;
}

export function NumerologyView({ onBack, timezone, now = () => new Date(), userId, catalog: catalogProp }: NumerologyViewProps) {
  const [previewCatalog, setPreviewCatalog] = useState<InterpretationCatalog | null>(null);
  const [nameIndex, setNameIndex] = useState<number | null>(null);
  const [editing, setEditing] = useState(true);
  // Development-only layout preview with SYNTHETIC placeholder text. NODE_ENV is a build-time
  // constant, so this whole branch (and the fixture chunk) is removed from production builds.
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' && !catalogProp && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('numerologyPreview') === 'synthetic') {
      import('../../../packages/numerology/src/interpretations/syntheticFixtures').then((m) =>
        setPreviewCatalog(createInterpretationCatalog(m.SYNTHETIC_INTERPRETATIONS, { version: m.SYNTHETIC_CONTENT_VERSION, mode: 'PREVIEW' }))
      );
    }
  }, [catalogProp]);
  // 53018: the catalog prop is a test seam only. Production always uses the published (gated) catalog.
  const catalog = process.env.NODE_ENV === 'production' ? PUBLISHED_NUMEROLOGY_CATALOG : catalogProp ?? previewCatalog ?? PUBLISHED_NUMEROLOGY_CATALOG;
  const [day, setDay] = useState('');
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [names, setNames] = useState<NameField[]>([{ label: 'BIRTH_NAME', value: '' }]);
  const [profile, setProfile] = useState<NumerologyProfile | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [attempt, setAttempt] = useState(0);

  /** F2: any change to a calculation input removes the old results. */
  function invalidate() {
    setEditing(true);
    if (profile || formError) {
      setProfile(null);
      setFormError(null);
      setStatus('Your details changed. Select “Show my numbers” to calculate again.');
    }
  }

  function fail(message: string) {
    setAttempt((a) => a + 1);
    setFormError(message);
    setProfile(null);
    setStatus('');
  }

  function calculate(e?: React.FormEvent) {
    e?.preventDefault();
    const dateCheck = validateDateFields(day, month, year);
    if (dateCheck.ok === false) return fail(dateCheck.message);
    let today: GregorianDate;
    try {
      today = calendarDateInTimeZone(now(), timezone);
    } catch {
      return fail('Your time zone setting could not be read, so today’s date is unknown.');
    }
    const birthDate = dateCheck.ok === true ? dateCheck.date : undefined;
    if (!birthDate && names.every((n) => n.value.trim() === '')) return fail('Enter a birth date, a name, or both.');
    const next = buildNumerologyProfile({ birthDate, names: names.map((n) => ({ label: n.label, name: n.value })), today });
    // F3: a real calendar date that is after today (in the user's own time zone) is rejected.
    // Impossible dates are left to the engine's own INVALID_DATE message.
    if (next.birthDate.status === 'OK' && compareDates(next.birthDate.result, today) > 0) {
      return fail(`That birth date is after today (${formatDate(today)}). Check the day, month and year.`);
    }
    setFormError(null);
    setProfile(next);
    setNameIndex(null);
    setEditing(false);
    const shown = countShownNumbers(next);
    const problems = (next.birthDate.status === 'INVALID' ? 1 : 0) + next.names.filter((n) => n.indianName.status === 'INVALID').length;
    const message = `${shown} ${shown === 1 ? 'number' : 'numbers'} calculated.` + (problems ? ` ${problems} ${problems === 1 ? 'entry needs' : 'entries need'} attention.` : '');
    // Identical text is not re-announced by screen readers, so a repeat calculation says so.
    setStatus((prev) => (prev === message ? `Calculated again. ${message}` : message));
  }

  function updateName(index: number, patch: Partial<NameField>) {
    invalidate();
    setNames((prev) => prev.map((n, i) => (i === index ? { ...n, ...patch } : n)));
  }

  const nameLegend = (i: number) => (names.length > 1 ? `Name ${i + 1}` : 'Name');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, paddingBottom: spacing.xxl, fontFamily: 'sans-serif', color: theme.colors.textPrimary, maxWidth: 720, width: '100%', margin: '0 auto', minWidth: 0 }}>
      <div>
        <button type="button" onClick={onBack} aria-label="Back to Explore" style={theme.backButtonStyle}>
          <span style={{ fontSize: 16, lineHeight: 1 }} aria-hidden="true">←</span>
          Explore
        </button>
      </div>
      <PageHeader title="Numerology" subtitle="Your numbers, calculated from your birth date and name." />

      {profile && !editing && (
        <SurfaceCard>
          <div data-testid="num-input-summary" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap', minWidth: 0 }}>
            <p style={{ ...typography.body, minWidth: 0, overflowWrap: 'anywhere' }}>{inputSummary(profile)}</p>
            <button type="button" onClick={() => setEditing(true)} aria-expanded={false} aria-controls="num-details-form" style={{ ...theme.linkButtonStyle, minHeight: 44, padding: '0 4px' }}>
              Edit details
            </button>
          </div>
        </SurfaceCard>
      )}
      <div hidden={!!profile && !editing}>
      <SurfaceCard>
        <form id="num-details-form" onSubmit={calculate} noValidate aria-label="Numerology details" style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, minWidth: 0 }}>
          <p style={typography.meta}>
            Calculated on this device. What you enter here is not saved or sent anywhere.
          </p>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Birth date</legend>
            <div data-testid="num-date-row" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.8fr) minmax(0, 1.3fr)', gap: spacing.sm }}>
              <label style={labelStyle}>
                Day
                <input id="num-birth-day" inputMode="numeric" autoComplete="off" value={day} onChange={(e) => { invalidate(); setDay(e.target.value); }} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Month
                <select id="num-birth-month" value={month} onChange={(e) => { invalidate(); setMonth(e.target.value); }} style={inputStyle}>
                  <option value="">Choose</option>
                  {/* Three-letter names so the closed select is never clipped on 320px screens. */}
                  {MONTHS.map((m, i) => (
                    <option key={m} value={String(i + 1)}>{m.slice(0, 3)}</option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                Year
                <input id="num-birth-year" inputMode="numeric" autoComplete="off" value={year} onChange={(e) => { invalidate(); setYear(e.target.value); }} style={inputStyle} />
              </label>
            </div>
          </fieldset>

          <p style={typography.meta}>
            Type names in English (Roman) letters, the way you usually spell them. Different spellings give different numbers.
          </p>
          {names.map((n, i) => (
            <fieldset key={i} style={fieldsetStyle}>
              <legend style={legendStyle}>{nameLegend(i)}</legend>
              <label style={labelStyle}>
                Which name{names.length > 1 && <span style={visuallyHidden}>{` (name ${i + 1})`}</span>}
                <select id={`num-name-${i + 1}-type`} value={n.label} onChange={(e) => updateName(i, { label: e.target.value as ProfileNameLabel })} style={inputStyle}>
                  {(Object.keys(NAME_LABELS) as ProfileNameLabel[]).map((l) => (
                    <option key={l} value={l}>{NAME_LABELS[l]}</option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                {NAME_LABELS[n.label]}{names.length > 1 && <span style={visuallyHidden}>{` (name ${i + 1})`}</span>}
                <input id={`num-name-${i + 1}`} autoComplete="off" spellCheck={false} autoCorrect="off" autoCapitalize="words" value={n.value} onChange={(e) => updateName(i, { value: e.target.value })} style={inputStyle} />
              </label>
            </fieldset>
          ))}
          {names.length === 1 ? (
            <button type="button" onClick={() => { invalidate(); setNames((p) => [...p, { label: p[0].label === 'BIRTH_NAME' ? 'EVERYDAY_NAME' : 'BIRTH_NAME', value: '' }]); }} style={theme.linkButtonStyle}>
              + Compare another name
            </button>
          ) : (
            <button type="button" onClick={() => { invalidate(); setNames((p) => p.slice(0, 1)); }} style={theme.linkButtonStyle}>
              Remove the second name
            </button>
          )}

          {formError && (
            <p key={attempt} role="alert" style={{ ...typography.body, color: theme.colors.danger }}>{formError}</p>
          )}
          <PrimaryButton type="submit">Show my numbers</PrimaryButton>
          {/* F5: one always-mounted, short status region so results are announced on every calculation. */}
          <p role="status" aria-live="polite" data-testid="num-status" style={visuallyHidden}>{status}</p>
        </form>
      </SurfaceCard>
      </div>

      {profile && (
        <>
          <ReadingSection profile={profile} catalog={catalog} nameIndex={nameIndex} onSelectName={setNameIndex} />
          <details data-testid="num-calculations">
            <summary style={{ ...typography.bodyStrong, cursor: 'pointer', color: theme.colors.info, minHeight: 44, display: 'flex', alignItems: 'center' }}>
              How each number was calculated
            </summary>
            <div style={{ marginTop: spacing.md }}>
              <ProfileResults profile={profile} timezone={timezone} />
            </div>
          </details>
          {/* Personal Style Guidance -- own PENDING review gate; birth number only. Unchanged by I2, kept visible outside the calculations disclosure. */}
          {profile.birthDate.status === 'OK' && <StyleColourPanel birthDate={profile.birthDate.result} today={profile.today} userId={userId} />}
        </>
      )}
    </div>
  );
}

function inputSummary(p: NumerologyProfile): string {
  const parts: string[] = [];
  if (p.birthDate.status === 'OK') parts.push(`Born ${formatDate(p.birthDate.result)}`);
  for (const n of p.names) if (n.input.trim()) parts.push(n.input.trim());
  return parts.join(' · ');
}

function ReadingSection({ profile, catalog, nameIndex, onSelectName }: { profile: NumerologyProfile; catalog: InterpretationCatalog; nameIndex: number | null; onSelectName: (i: number) => void }) {
  const model = useMemo(() => buildReadingModel(profile, catalog, nameIndex), [profile, catalog, nameIndex]);
  if (model.indian.length + model.pythagorean.length === 0) return null;
  const nameOptions = usableNameIndexes(profile).map((i) => ({ index: i, label: profile.names[i].input.trim() || NAME_LABELS[profile.names[i].label] }));
  return <NumerologyReading model={model} nameOptions={nameOptions} onSelectName={onSelectName} />;
}

function countShownNumbers(p: NumerologyProfile): number {
  const ok = (s: ProfileSection<unknown>) => (s.status === 'OK' ? 1 : 0);
  let n = ok(p.indian.psychic) + ok(p.indian.destiny) + ok(p.pythagorean.lifePath) + ok(p.cycles.personalYear) + ok(p.cycles.personalMonth) + ok(p.cycles.personalDay);
  for (const nm of p.names) n += ok(nm.indianName) + ok(nm.pythagoreanExpression) + ok(nm.pythagoreanVowel) + ok(nm.pythagoreanConsonant);
  return n;
}

function ProfileResults({ profile, timezone }: { profile: NumerologyProfile; timezone: string }) {
  const birthError = profile.birthDate.status === 'INVALID' ? profile.birthDate.error : null;
  const hasBirth = profile.birthDate.status === 'OK';
  const todayLabel = formatDate(profile.today);
  // Card titles stay distinct even if both names use the same label.
  const nameTitle = (i: number) => {
    const label = NAME_LABELS[profile.names[i].label];
    const dup = profile.names.filter((n) => n.label === profile.names[i].label).length > 1;
    return dup ? `${label} ${i + 1}` : label;
  };
  return (
    <div data-testid="num-results" style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, minWidth: 0 }}>
      {birthError && (
        <p role="alert" style={{ ...typography.body, color: theme.colors.danger }}>{numerologyErrorMessage(birthError, 'birthDate')}</p>
      )}

      <ResultGroup id="num-indian" title="Indian · Chaldean" note="Aura's main method. Birth date numbers and the Chaldean name number.">
        {hasBirth && (
          <>
            <NumberCard title="Birth number" section={profile.indian.psychic} />
            <NumberCard title="Destiny number" section={profile.indian.destiny} />
          </>
        )}
        {profile.names.map((n, i) =>
          n.indianName.status === 'NOT_PROVIDED' ? null : n.indianName.status === 'INVALID' ? (
            <NameError key={`in-${i}`} label={nameTitle(i)} error={n.indianName.error} />
          ) : (
            <NumberCard
              key={`in-${i}`}
              title={`Name number · ${nameTitle(i)}`}
              subtitle={n.indianName.result.selected.normalizedInput}
              section={{ status: 'OK', result: n.indianName.result.selected }}
              alternative={n.indianName.result.alternative}
            />
          )
        )}
      </ResultGroup>

      <ResultGroup
        id="num-pythagorean"
        title="Pythagorean (separate method)"
        note="A different, modern Western method. Its letter values differ from the Chaldean ones, so its name numbers can differ too. The two are never combined."
      >
        {hasBirth && <NumberCard title="Life path number" section={profile.pythagorean.lifePath} />}
        {profile.names.map((n, i) =>
          n.pythagoreanExpression.status === 'OK' ? (
            <React.Fragment key={`py-${i}`}>
              <NumberCard title={`Expression · ${nameTitle(i)}`} subtitle={n.pythagoreanExpression.result.normalizedInput} section={n.pythagoreanExpression} />
              <NumberCard title={`Vowel number · ${nameTitle(i)}`} section={n.pythagoreanVowel} />
              <NumberCard title={`Consonant number · ${nameTitle(i)}`} section={n.pythagoreanConsonant} />
            </React.Fragment>
          ) : null
        )}
      </ResultGroup>

      {profile.names.filter((n) => n.indianName.status === 'OK').length > 1 && (
        <p style={typography.meta}>Different names, or different spellings, give different numbers. Neither name is treated as more correct.</p>
      )}

      {hasBirth && (
        <ResultGroup id="num-cycles" title="Personal cycles" note={`Modern calendar-year method. Today is ${todayLabel} (${timezone}).`}>
          <NumberCard title="Personal year" section={profile.cycles.personalYear} />
          <NumberCard title="Personal month" section={profile.cycles.personalMonth} />
          <NumberCard title="Personal day" section={profile.cycles.personalDay} />
          <NineYearCard profile={profile} />
        </ResultGroup>
      )}

      {hasBirth && profile.loShu.status === 'OK' && <LoShuCard grid={profile.loShu.result} />}


      <p style={typography.caption}>These are calculations only. They do not describe what any number means.</p>
    </div>
  );
}

function ResultGroup({ id, title, note, children }: { id: string; title: string; note: string; children: React.ReactNode }) {
  const items = React.Children.toArray(children).filter(Boolean);
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={id} style={{ display: 'flex', flexDirection: 'column', gap: spacing.md, minWidth: 0 }}>
      <div>
        <h2 id={id} style={typography.sectionTitle}>{title}</h2>
        <p style={{ ...typography.meta, marginTop: 4 }}>{note}</p>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: spacing.md }}>{items}</div>
    </section>
  );
}

function NameError({ label, error }: { label: string; error: SectionError }) {
  return (
    <SurfaceCard>
      <p style={typography.cardTitle}>{label}</p>
      <p role="alert" style={{ ...typography.body, color: theme.colors.danger, marginTop: 6 }}>{numerologyErrorMessage(error, 'name')}</p>
    </SurfaceCard>
  );
}

type AnyReduced = ReducedNumerologyResult<unknown, string, unknown>;

function NumberCard({ title, subtitle, section, alternative }: { title: string; subtitle?: string; section: ProfileSection<AnyReduced>; alternative?: AnyReduced }) {
  if (section.status !== 'OK') return null;
  const r = section.result;
  const masters = (r.intermediate as { masterNumbersEncountered?: number[] } | undefined)?.masterNumbersEncountered ?? [];
  return (
    <SurfaceCard>
      <div role="group" aria-label={`${title}: ${r.reducedValue}`} data-method-id={r.methodId} data-value={r.reducedValue} style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        <p style={{ ...typography.cardTitle, overflowWrap: 'anywhere' }}>{title}</p>
        {subtitle && <p style={{ ...typography.caption, overflowWrap: 'anywhere' }}>{subtitle}</p>}
        <p style={{ margin: 0, fontSize: 36, fontWeight: 900, lineHeight: 1 }}>{r.reducedValue}</p>
        {r.reductionChain.length > 1 && <p style={typography.meta}>{r.reductionChain.join(' → ')}</p>}
        <p style={typography.meta}>{METHOD_DESCRIPTIONS[r.methodId]}</p>
        <Trace methodId={r.methodId} warnings={r.warnings}>
          <StepList steps={r.steps} />
          {masters.length > 0 && (
            <p style={{ ...typography.caption, marginTop: 6 }}>
              {masters.join(', ')} appeared during the reduction. This method still reduces it to one digit.
            </p>
          )}
          {alternative && (
            <div style={{ marginTop: 8 }}>
              <p style={typography.caption}>
                Part-by-part (component) calculation: {alternative.reductionChain.join(' → ')}. It reaches the same final digit; the total before reducing may differ.
              </p>
              <StepList steps={alternative.steps} />
            </div>
          )}
        </Trace>
      </div>
    </SurfaceCard>
  );
}

function StepList({ steps }: { steps: CalculationStep[] }) {
  return (
    <ol style={{ margin: '8px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {steps.map((s, i) => (
        <li key={i} style={{ ...typography.caption, overflowWrap: 'anywhere' }}>
          {s.label}: <span style={{ fontFamily: 'var(--as-font-mono)' }}>{s.expression}</span>
        </li>
      ))}
    </ol>
  );
}

function Trace({ methodId, warnings = [], children }: { methodId: MethodId; warnings?: ValidationWarning[]; children: React.ReactNode }) {
  const notes = Array.from(new Set(warnings.map(numerologyNoteText).filter((t): t is string => Boolean(t))));
  return (
    <details>
      <summary style={{ ...typography.meta, cursor: 'pointer', color: theme.colors.info }}>How this was calculated</summary>
      {children}
      {notes.map((t) => (
        <p key={t} style={{ ...typography.caption, marginTop: 6, overflowWrap: 'anywhere' }}>Note: {t}</p>
      ))}
      <p style={{ ...typography.caption, marginTop: 6, fontFamily: 'var(--as-font-mono)', overflowWrap: 'anywhere' }}>Method: {methodId}</p>
    </details>
  );
}

function NineYearCard({ profile }: { profile: NumerologyProfile }) {
  const cycle = profile.cycles.nineYearCycle;
  if (cycle.status !== 'OK') return null;
  const years = cycle.result.years;
  return (
    <SurfaceCard>
      <div data-method-id={years[0].methodId} style={{ minWidth: 0 }}>
        <p style={typography.cardTitle}>Nine-year cycle</p>
        <p style={{ ...typography.caption, marginTop: 4 }}>Personal year for each calendar year, starting from the most recent personal year 1.</p>
        <ol aria-label="Nine-year cycle" style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(56px, 1fr))', gap: 6 }}>
          {years.map((y) => {
            const current = y.intermediate.year === profile.today.year;
            return (
              <li
                key={y.intermediate.year}
                aria-current={current ? 'true' : undefined}
                style={{ border: `1px solid ${current ? theme.colors.accentBorder : theme.colors.borderSubtle}`, background: current ? theme.colors.accentDim : 'transparent', borderRadius: 10, padding: '6px 4px', textAlign: 'center' }}
              >
                <div style={typography.caption}>{y.intermediate.year}</div>
                <div style={{ fontWeight: 900, fontSize: 18 }}>{y.reducedValue}</div>
              </li>
            );
          })}
        </ol>
        {/* F7: each year's own engine trace -- no arithmetic here. */}
        <Trace methodId={years[0].methodId} warnings={years.flatMap((y) => y.warnings)}>
          <ol style={{ margin: '8px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {years.map((y) => (
              <li key={y.intermediate.year} style={{ ...typography.caption, overflowWrap: 'anywhere' }}>
                {y.intermediate.year}: <span style={{ fontFamily: 'var(--as-font-mono)' }}>{y.steps.map((s) => s.expression).join('; ')}</span>
              </li>
            ))}
          </ol>
        </Trace>
      </div>
    </SurfaceCard>
  );
}

function LoShuCard({ grid }: { grid: Extract<NumerologyProfile['loShu'], { status: 'OK' }>['result'] }) {
  const g = grid.intermediate;
  const lineName = (type: string) => (type === 'ROW' ? 'Row' : type === 'COLUMN' ? 'Column' : 'Diagonal');
  return (
    <section aria-labelledby="num-loshu" style={{ display: 'flex', flexDirection: 'column', gap: spacing.md, minWidth: 0 }}>
      <div>
        <h2 id="num-loshu" style={typography.sectionTitle}>Lo Shu grid</h2>
        <p style={{ ...typography.meta, marginTop: 4 }}>
          Modern birth-date grid on the traditional 4-9-2 square. Empty cells simply mean that digit is not in your birth date.
        </p>
      </div>
      <SurfaceCard>
        <div data-method-id={grid.methodId} style={{ minWidth: 0 }}>
          <table aria-label="Lo Shu grid" style={{ borderCollapse: 'separate', borderSpacing: 6, margin: '0 auto' }}>
            <tbody>
              {LO_SHU_LAYOUT.map((row, ri) => (
                <tr key={ri}>
                  {row.map((d) => {
                    const count = g.counts[d];
                    return (
                      <td
                        key={d}
                        aria-label={count > 0 ? `${d}: appears ${count} ${count === 1 ? 'time' : 'times'}` : `${d}: not in birth date`}
                        style={{ width: 64, height: 64, borderRadius: 10, border: `1px solid ${theme.colors.borderDefault}`, textAlign: 'center', verticalAlign: 'middle', fontWeight: 900, fontSize: 18, color: count > 0 ? theme.colors.textPrimary : theme.colors.textMuted }}
                      >
                        {count > 0 ? String(d).repeat(count) : ''}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ ...typography.meta, marginTop: 10 }}>
            Complete lines: {g.completeLines.length ? g.completeLines.map((l) => `${lineName(l.type)} ${l.digits.join('-')}`).join(', ') : 'none'}
          </p>
          {g.repeated.length > 0 && (
            <p style={{ ...typography.meta, marginTop: 4 }}>Repeated: {g.repeated.map((r) => `${r.digit} × ${r.count}`).join(', ')}</p>
          )}
          {/* F7: the engine's own steps for the grid. */}
          <Trace methodId={grid.methodId} warnings={grid.warnings}>
            <StepList steps={grid.steps} />
          </Trace>
        </div>
      </SurfaceCard>
    </section>
  );
}

const fieldsetStyle: React.CSSProperties = { border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: spacing.sm, minWidth: 0 };
const legendStyle: React.CSSProperties = { ...typography.bodyStrong, marginBottom: spacing.sm, padding: 0 };
const labelStyle: React.CSSProperties = { ...typography.meta, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 };
const inputStyle: React.CSSProperties = {
  minHeight: 44,
  borderRadius: 10,
  border: `1px solid ${theme.colors.borderDefault}`,
  background: 'rgba(15, 23, 42, 0.75)',
  color: theme.colors.textPrimary,
  padding: '0 10px',
  fontSize: 16,
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
};
const visuallyHidden: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
};
