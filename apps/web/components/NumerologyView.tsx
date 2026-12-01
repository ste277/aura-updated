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
 */
import React, { useState } from 'react';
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
} from '../../../packages/numerology/src';
import * as theme from './theme';
import { spacing, typography } from './theme';
import { PageHeader, PrimaryButton, SurfaceCard } from './ui';

export const NUMEROLOGY_CONTENT_REVIEW: { status: string } = reviewStatus;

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
      const shown = cp !== undefined && cp > 0x20 ? `“${String.fromCodePoint(cp)}” can't be used. ` : 'This name has a character that can’t be used. ';
      return `${shown}Use English letters A–Z (for example, write José as Jose). Spaces, hyphens and apostrophes are fine.`;
    }
    default:
      return field === 'name' ? 'This name can’t be used.' : 'This date can’t be used.';
  }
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
}

export function NumerologyView({ onBack, timezone, now = () => new Date() }: NumerologyViewProps) {
  const [day, setDay] = useState('');
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [names, setNames] = useState<NameField[]>([{ label: 'BIRTH_NAME', value: '' }]);
  const [profile, setProfile] = useState<NumerologyProfile | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  function calculate(e?: React.FormEvent) {
    e?.preventDefault();
    const filled = [day, month, year].filter((v) => v.trim() !== '').length;
    if (filled > 0 && filled < 3) {
      setFormError('Enter the day, month and year of your birth date.');
      setProfile(null);
      return;
    }
    let today: GregorianDate;
    try {
      today = calendarDateInTimeZone(now(), timezone);
    } catch {
      setFormError('Your time zone setting could not be read, so today’s date is unknown.');
      setProfile(null);
      return;
    }
    const birthDate = filled === 3 ? { year: Number(year), month: Number(month), day: Number(day) } : undefined;
    if (!birthDate && names.every((n) => n.value.trim() === '')) {
      setFormError('Enter a birth date, a name, or both.');
      setProfile(null);
      return;
    }
    setFormError(null);
    setProfile(buildNumerologyProfile({ birthDate, names: names.map((n) => ({ label: n.label, name: n.value })), today }));
  }

  function updateName(index: number, patch: Partial<NameField>) {
    setNames((prev) => prev.map((n, i) => (i === index ? { ...n, ...patch } : n)));
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, paddingBottom: spacing.xxl, color: theme.colors.textPrimary, maxWidth: 720, width: '100%', margin: '0 auto' }}>
      <div>
        <button type="button" onClick={onBack} aria-label="Back to Explore" style={theme.backButtonStyle}>
          <span style={{ fontSize: 16, lineHeight: 1 }} aria-hidden="true">←</span>
          Explore
        </button>
      </div>
      <PageHeader title="Numerology" subtitle="Your numbers, calculated from your birth date and name." />

      <SurfaceCard>
        <form onSubmit={calculate} noValidate aria-label="Numerology details" style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
          <p style={typography.meta}>
            Calculated on this device. What you enter here is not saved or sent anywhere.
          </p>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Birth date</legend>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(64px, 1fr) minmax(120px, 2fr) minmax(84px, 1.3fr)', gap: spacing.sm }}>
              <label style={labelStyle}>
                Day
                <input aria-label="Birth day" inputMode="numeric" autoComplete="off" maxLength={2} value={day} onChange={(e) => setDay(e.target.value)} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Month
                <select aria-label="Birth month" value={month} onChange={(e) => setMonth(e.target.value)} style={inputStyle}>
                  <option value="">Month</option>
                  {MONTHS.map((m, i) => (
                    <option key={m} value={String(i + 1)}>{m}</option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                Year
                <input aria-label="Birth year" inputMode="numeric" autoComplete="off" maxLength={4} value={year} onChange={(e) => setYear(e.target.value)} style={inputStyle} />
              </label>
            </div>
          </fieldset>

          <fieldset style={fieldsetStyle}>
            <legend style={legendStyle}>Name</legend>
            <p style={typography.meta}>
              Type the name in English (Roman) letters, the way you usually spell it. Different spellings give different numbers.
            </p>
            {names.map((n, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: spacing.sm }}>
                <label style={labelStyle}>
                  Which name
                  <select aria-label={`Name ${i + 1} type`} value={n.label} onChange={(e) => updateName(i, { label: e.target.value as ProfileNameLabel })} style={inputStyle}>
                    {(Object.keys(NAME_LABELS) as ProfileNameLabel[]).map((l) => (
                      <option key={l} value={l}>{NAME_LABELS[l]}</option>
                    ))}
                  </select>
                </label>
                <label style={labelStyle}>
                  {NAME_LABELS[n.label]}
                  <input aria-label={`Name ${i + 1}`} autoComplete="off" spellCheck={false} autoCorrect="off" autoCapitalize="words" value={n.value} onChange={(e) => updateName(i, { value: e.target.value })} style={inputStyle} />
                </label>
              </div>
            ))}
            {names.length === 1 ? (
              <button type="button" onClick={() => setNames((p) => [...p, { label: p[0].label === 'BIRTH_NAME' ? 'EVERYDAY_NAME' : 'BIRTH_NAME', value: '' }])} style={theme.linkButtonStyle}>
                + Compare another name
              </button>
            ) : (
              <button type="button" onClick={() => setNames((p) => p.slice(0, 1))} style={theme.linkButtonStyle}>
                Remove the second name
              </button>
            )}
          </fieldset>

          {formError && (
            <p role="alert" style={{ ...typography.body, color: theme.colors.danger }}>{formError}</p>
          )}
          <PrimaryButton type="submit">Show my numbers</PrimaryButton>
        </form>
      </SurfaceCard>

      {profile && <ProfileResults profile={profile} timezone={timezone} />}
    </div>
  );
}

function ProfileResults({ profile, timezone }: { profile: NumerologyProfile; timezone: string }) {
  const birthError = profile.birthDate.status === 'INVALID' ? profile.birthDate.error : null;
  const hasBirth = profile.birthDate.status === 'OK';
  const todayLabel = `${profile.today.day} ${MONTHS[profile.today.month - 1]} ${profile.today.year}`;
  return (
    <div aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl }}>
      {birthError && (
        <p role="alert" style={{ ...typography.body, color: theme.colors.danger }}>{numerologyErrorMessage(birthError, 'birthDate')}</p>
      )}

      <ResultGroup
        id="num-indian"
        title="Indian · Chaldean"
        note="Aura's main method. Birth date numbers and the Chaldean name number."
      >
        {hasBirth && (
          <>
            <NumberCard title="Birth number" section={profile.indian.psychic} />
            <NumberCard title="Destiny number" section={profile.indian.destiny} />
          </>
        )}
        {profile.names.map((n, i) =>
          n.indianName.status === 'NOT_PROVIDED' ? null : n.indianName.status === 'INVALID' ? (
            <NameError key={`in-${i}`} label={NAME_LABELS[n.label]} error={n.indianName.error} />
          ) : (
            <NumberCard
              key={`in-${i}`}
              title={`Name number · ${NAME_LABELS[n.label]}`}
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
              <NumberCard title={`Expression · ${NAME_LABELS[n.label]}`} subtitle={n.pythagoreanExpression.result.normalizedInput} section={n.pythagoreanExpression} />
              <NumberCard title={`Vowel number · ${NAME_LABELS[n.label]}`} section={n.pythagoreanVowel} />
              <NumberCard title={`Consonant number · ${NAME_LABELS[n.label]}`} section={n.pythagoreanConsonant} />
            </React.Fragment>
          ) : null
        )}
      </ResultGroup>

      {profile.names.filter((n) => n.indianName.status === 'OK').length > 1 && (
        <p style={typography.meta}>Different names, or different spellings, give different numbers. Neither name is treated as more correct.</p>
      )}

      {hasBirth && (
        <ResultGroup
          id="num-cycles"
          title="Personal cycles"
          note={`Modern calendar-year method. Today is ${todayLabel} (${timezone}).`}
        >
          <NumberCard title="Personal year" section={profile.cycles.personalYear} />
          <NumberCard title="Personal month" section={profile.cycles.personalMonth} />
          <NumberCard title="Personal day" section={profile.cycles.personalDay} />
          <NineYearRow profile={profile} />
        </ResultGroup>
      )}

      {hasBirth && profile.loShu.status === 'OK' && <LoShuCard grid={profile.loShu.result} />}

      <p style={typography.caption}>
        These are calculations only. Explanations of what each number traditionally represents are being prepared and reviewed.
      </p>
    </div>
  );
}

function ResultGroup({ id, title, note, children }: { id: string; title: string; note: string; children: React.ReactNode }) {
  const items = React.Children.toArray(children).filter(Boolean);
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={id} style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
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
  const masters = ((r.intermediate as { masterNumbersEncountered?: number[] } | undefined)?.masterNumbersEncountered ?? []);
  return (
    <SurfaceCard>
      <div data-method-id={r.methodId} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <p style={typography.cardTitle}>{title}</p>
        {subtitle && <p style={typography.caption}>{subtitle}</p>}
        <p style={{ margin: 0, fontSize: 36, fontWeight: 900, lineHeight: 1 }} aria-label={`${title}: ${r.reducedValue}`}>{r.reducedValue}</p>
        {r.reductionChain.length > 1 && <p style={typography.meta}>{r.reductionChain.join(' → ')}</p>}
        <p style={typography.meta}>{METHOD_DESCRIPTIONS[r.methodId]}</p>
        <Trace steps={r.steps} warnings={r.warnings} methodId={r.methodId} masters={masters} alternative={alternative} />
      </div>
    </SurfaceCard>
  );
}

function Trace({ steps, warnings, methodId, masters, alternative }: { steps: CalculationStep[]; warnings: ValidationWarning[]; methodId: MethodId; masters: number[]; alternative?: AnyReduced }) {
  return (
    <details>
      <summary style={{ ...typography.meta, cursor: 'pointer', color: theme.colors.info }}>How this was calculated</summary>
      <ol style={{ margin: '8px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {steps.map((s, i) => (
          <li key={i} style={typography.caption}>
            {s.label}: <span style={{ fontFamily: 'var(--as-font-mono)' }}>{s.expression}</span>
          </li>
        ))}
      </ol>
      {masters.length > 0 && (
        <p style={{ ...typography.caption, marginTop: 6 }}>
          {masters.join(', ')} appeared during the reduction. This method still reduces it to one digit.
        </p>
      )}
      {warnings.map((w) => (
        <p key={w.code} style={{ ...typography.caption, marginTop: 6 }}>Note: {w.message}.</p>
      ))}
      {alternative && (
        <div style={{ marginTop: 8 }}>
          <p style={typography.caption}>
            Part-by-part (component) calculation: {alternative.reductionChain.join(' → ')}. It reaches the same final digit; only the total before reducing differs.
          </p>
          <ol style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {alternative.steps.map((s, i) => (
              <li key={i} style={typography.caption}>
                {s.label}: <span style={{ fontFamily: 'var(--as-font-mono)' }}>{s.expression}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <p style={{ ...typography.caption, marginTop: 6, fontFamily: 'var(--as-font-mono)' }}>Method: {methodId}</p>
    </details>
  );
}

function NineYearRow({ profile }: { profile: NumerologyProfile }) {
  const cycle = profile.cycles.nineYearCycle;
  if (cycle.status !== 'OK') return null;
  return (
    <SurfaceCard>
      <p style={typography.cardTitle}>Nine-year cycle</p>
      <p style={{ ...typography.caption, marginTop: 4 }}>Personal year for each calendar year, starting from the most recent personal year 1.</p>
      <ol aria-label="Nine-year cycle" style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(64px, 1fr))', gap: 6 }}>
        {cycle.result.years.map((y) => {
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
    </SurfaceCard>
  );
}

function LoShuCard({ grid }: { grid: Extract<NumerologyProfile['loShu'], { status: 'OK' }>['result'] }) {
  const g = grid.intermediate;
  const lineName = (type: string) => (type === 'ROW' ? 'Row' : type === 'COLUMN' ? 'Column' : 'Diagonal');
  return (
    <section aria-labelledby="num-loshu" style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
      <div>
        <h2 id="num-loshu" style={typography.sectionTitle}>Lo Shu grid</h2>
        <p style={{ ...typography.meta, marginTop: 4 }}>
          Modern birth-date grid on the traditional 4-9-2 square. Empty cells simply mean that digit is not in your birth date.
        </p>
      </div>
      <SurfaceCard>
        <div role="table" aria-label="Lo Shu grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 72px))', gap: 6, justifyContent: 'center' }}>
          {LO_SHU_LAYOUT.map((row, ri) => (
            <div role="row" key={ri} style={{ display: 'contents' }}>
              {row.map((d) => {
                const count = g.counts[d];
                return (
                  <div
                    role="cell"
                    key={d}
                    aria-label={count > 0 ? `${d}: appears ${count} ${count === 1 ? 'time' : 'times'}` : `${d}: not in birth date`}
                    style={{ aspectRatio: '1 / 1', borderRadius: 10, border: `1px solid ${theme.colors.borderDefault}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 18, color: count > 0 ? theme.colors.textPrimary : theme.colors.textMuted }}
                  >
                    {count > 0 ? String(d).repeat(count) : ''}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <p style={{ ...typography.meta, marginTop: 10 }}>
          Complete lines: {g.completeLines.length ? g.completeLines.map((l) => `${lineName(l.type)} ${l.digits.join('-')}`).join(', ') : 'none'}
        </p>
        {g.repeated.length > 0 && (
          <p style={{ ...typography.meta, marginTop: 4 }}>Repeated: {g.repeated.map((r) => `${r.digit} × ${r.count}`).join(', ')}</p>
        )}
        <p style={{ ...typography.caption, marginTop: 4 }}>
          From {formatDigits(g.digitSource)} ({g.zerosExcluded} zero{g.zerosExcluded === 1 ? '' : 's'} left out). Method: {grid.methodId}
        </p>
      </SurfaceCard>
    </section>
  );
}

function formatDigits(s: string): string {
  return `${s.slice(6, 8)}-${s.slice(4, 6)}-${s.slice(0, 4)}`;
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
  padding: '0 12px',
  fontSize: 16,
  width: '100%',
  boxSizing: 'border-box',
};
