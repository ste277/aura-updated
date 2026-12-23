'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { useSessionFetch, useSessionState } from '../lib/sessionOperation';
import { eveningPassage, readWisdomChoice, saveWisdomChoice, TRADITION_NAME, type WisdomChoice, type WisdomTradition } from '../lib/wisdomChoice';
import type { ReadingPassage } from '../lib/wisdomReading';
import { Icon } from './Icon';
import { LoadingBlock } from './Skeleton';
import { rem, spacing, tokens, typography } from './theme';
import { BackLink, PageHeader, SectionHeader, SurfaceCard, TextButton } from './ui';

/**
 * AURA-WISDOM-05 -- Wisdom: passages from the Bhagavad Gita or the Thirukkural, to browse and read at one's own pace.
 *
 * A reading experience, not guidance: no mood, journal or situation is read, nothing is recommended, counted or
 * completed. DEVELOPMENT ONLY. Every production build gets ./WisdomView.unpublished instead of this module
 * (wisdom-build-exclusion.js), so neither the screen nor its content is ever deployed.
 */
export function isWisdomAvailable(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return nodeEnv !== 'production';
}

export const WISDOM_EXPLORE_CARD: { kicker: string; actionLabel: string; description: string } | null = {
  kicker: 'Wisdom',
  actionLabel: 'Read a passage',
  description: 'Passages from the Bhagavad Gita and the Thirukkural, with their meaning.',
};

const LINK: React.CSSProperties = { minHeight: 44, fontSize: rem(14) };
const PAGE: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: spacing.xxl, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body)', color: tokens.textPrimary };
const TRADITIONS: readonly { id: WisdomTradition; about: string }[] = [
  { id: 'gita', about: 'A conversation between Krishna and Arjuna about action, duty and a steady mind. Sanskrit.' },
  { id: 'kural', about: 'Thiruvalluvar’s couplets on virtue, public life and love. Tamil.' },
];
type Loaded = { status: 'loading' } | { status: 'error' } | { status: 'loaded'; passages: ReadingPassage[] };

function isPassages(body: unknown): body is { passages: ReadingPassage[] } {
  const list = (body as { passages?: unknown } | null)?.passages;
  return Array.isArray(list) && list.length > 0 && list.every((p) => typeof p?.id === 'string' && typeof p.translation?.text === 'string' && typeof p.meaning === 'string');
}

export interface WisdomViewProps {
  account: string;
  /** The owner's local date, "YYYY-MM-DD": decides the evening passage, nothing else does. */
  today: string;
  /** Opened from Home's evening line: straight to this evening's passage. */
  startWithEvening?: boolean;
  backLabel: string;
  onBack: () => void;
}

export function WisdomView({ account, today, startWithEvening = false, backLabel, onBack }: WisdomViewProps) {
  const fetchImpl = useSessionFetch();
  const [choice, setChoice] = useSessionState<WisdomChoice | null>(() => readWisdomChoice(account));
  const [choosing, setChoosing] = useSessionState(false);
  const [library, setLibrary] = useSessionState<Loaded>({ status: 'loading' });
  const [openId, setOpenId] = useSessionState<string | null>(null);
  const [evening, setEvening] = useSessionState(startWithEvening);
  // The evening's passage stays the same while it is open, also past midnight.
  const [date] = useSessionState(today);
  const root = useRef<HTMLDivElement>(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    setLibrary({ status: 'loading' });
    let body: unknown = null;
    try {
      const res = await fetchImpl('/api/wisdom/passages');
      if (res.ok) body = await res.json();
    } catch { /* told below */ }
    if (mine === turn.current) setLibrary(isPassages(body) ? { status: 'loaded', passages: body.passages } : { status: 'error' });
  }, [fetchImpl, setLibrary]);
  useEffect(() => {
    void load();
    return () => { turn.current++; };
  }, [load]);

  const choose = (next: WisdomChoice) => { setChoice(next); saveWisdomChoice(account, next); };
  /** A new page inside the screen starts at its top, with the keyboard and screen readers on its title. */
  const arrive = useCallback((selector = 'h1') => {
    setTimeout(() => {
      const target = root.current?.querySelector<HTMLElement>(selector);
      if (!target) return;
      if (target.tagName === 'H1') { target.setAttribute('tabindex', '-1'); root.current?.scrollIntoView?.({ block: 'start' }); }
      target.focus({ preventScroll: target.tagName === 'H1' });
    }, 0);
  }, []);

  // Opened from a row further down another screen, or after "Try again", whether it worked or not: begin at this screen's title.
  const settled = library.status;
  useEffect(() => { if (settled !== 'loading') arrive(); }, [settled, arrive]);

  const passages = library.status === 'loaded' && choice ? library.passages.filter((p) => p.tradition === choice.tradition) : [];
  const tonight = library.status === 'loaded' && choice && evening ? eveningPassage(library.passages, choice.tradition, date) : null;
  const open = tonight ?? passages.find((p) => p.id === openId) ?? null;
  const openPassage = (id: string) => { setEvening(false); setOpenId(id); arrive(); };

  if (library.status !== 'loaded') {
    return (
      <div ref={root} style={PAGE}>
        <BackLink label={backLabel} onClick={onBack} />
        <PageHeader title="Wisdom" />
        {library.status === 'loading' ? <SurfaceCard><LoadingBlock label="Opening the passages" lines={5} /></SurfaceCard> : (
          <div role="alert">
            <p style={{ ...typography.body, color: tokens.textSecondary }}>Couldn&apos;t open the passages.</p>
            <TextButton style={LINK} onClick={() => void load()}>Try again</TextButton>
          </div>
        )}
      </div>
    );
  }

  if (!choice || choosing) {
    return (
      <div ref={root} style={PAGE}>
        <BackLink label={choice ? 'Wisdom' : backLabel} onClick={choice ? () => { setChoosing(false); arrive(); } : onBack} />
        <PageHeader title="Wisdom" subtitle="What would you like to read?" />
        <div style={{ display: 'grid', gap: spacing.md }}>
          {TRADITIONS.map(({ id, about }) => (
            <button key={id} type="button" data-tradition={id} aria-current={choice?.tradition === id ? 'true' : undefined} onClick={() => { choose({ tradition: id, evening: choice?.evening ?? false }); setChoosing(false); setOpenId(null); setEvening(false); arrive(); }} style={{ display: 'block', width: '100%', boxSizing: 'border-box', textAlign: 'left', cursor: 'pointer', padding: spacing.lg, borderRadius: 16, border: `1px solid ${choice?.tradition === id ? tokens.accent : tokens.cardBorder}`, background: tokens.cardBg, boxShadow: tokens.cardShadow, color: tokens.textPrimary, fontFamily: 'inherit' }}>
              <span style={{ ...typography.sectionTitle, display: 'block', fontFamily: 'var(--as-title-font, inherit)' }}>{TRADITION_NAME[id]}</span>
              <span style={{ ...typography.body, display: 'block', marginTop: spacing.xs, color: tokens.textSecondary }}>{about}</span>
            </button>
          ))}
        </div>
        <p style={typography.caption}>You can change this at any time. Your choice stays on this device and is removed when you sign out.</p>
      </div>
    );
  }

  if (open) {
    const at = passages.indexOf(open);
    const close = () => {
      if (evening) { onBack(); return; }
      const from = open.id;
      setOpenId(null);
      arrive(`[data-passage="${from}"]`);
    };
    return (
      <div ref={root} style={PAGE}>
        <BackLink label={evening ? backLabel : 'Wisdom'} onClick={close} />
        <Passage passage={open} />
        <nav aria-label="More passages" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: spacing.lg, borderTop: `1px solid ${tokens.borderSubtle}`, paddingTop: spacing.sm }}>
          {evening ? <TextButton style={LINK} onClick={() => { setEvening(false); setOpenId(null); arrive(); }}>All passages →</TextButton> : (
            <>
              {at > 0 ? <TextButton style={LINK} ariaLabel={`Previous: ${passages[at - 1].title}`} onClick={() => openPassage(passages[at - 1].id)}>← Previous</TextButton> : <span />}
              {at < passages.length - 1 && <TextButton style={LINK} ariaLabel={`Next: ${passages[at + 1].title}`} onClick={() => openPassage(passages[at + 1].id)}>Next →</TextButton>}
            </>
          )}
        </nav>
        <Draft />
      </div>
    );
  }

  const themes = [...new Set(passages.map((p) => p.theme))];
  return (
    <div ref={root} style={PAGE}>
      <BackLink label={backLabel} onClick={onBack} />
      <div>
        <PageHeader title="Wisdom" subtitle={`From the ${TRADITION_NAME[choice.tradition]}`} />
        <TextButton style={LINK} onClick={() => { setChoosing(true); arrive(); }}>Choose another tradition</TextButton>
      </div>
      {themes.map((theme) => (
        <section key={theme} data-theme={theme}>
          <SectionHeader label={theme} />
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {passages.filter((p) => p.theme === theme).map((p) => (
              <li key={p.id} style={{ borderTop: `1px solid ${tokens.borderSubtle}` }}>
                <button type="button" data-passage={p.id} onClick={() => openPassage(p.id)} style={{ display: 'flex', alignItems: 'center', gap: spacing.md, width: '100%', minHeight: 60, padding: `${spacing.sm}px 0`, border: 'none', background: 'transparent', color: tokens.textPrimary, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ ...typography.bodyStrong, display: 'block', fontSize: rem(15) }}>{p.title}</span>
                    <span style={{ ...typography.caption, display: 'block', marginTop: 2 }}>{p.reference}</span>
                  </span>
                  <span style={{ color: tokens.textMuted }}><Icon name="chevronRight" size={18} /></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <EveningSetting on={choice.evening} onChange={(on) => choose({ ...choice, evening: on })} />
      <Draft />
    </div>
  );
}

/** The translator's words first and alone; everything Aura wrote is below, and says so. */
function Passage({ passage }: { passage: ReadingPassage }) {
  const { translation, second } = passage;
  return (
    <article data-reading={passage.id} style={{ display: 'flex', flexDirection: 'column', gap: spacing.xxl }}>
      <PageHeader title={passage.title} subtitle={passage.reference} />
      <Quotation translation={translation} speakers={passage.speakers} large />
      <section aria-labelledby={`meaning-${passage.id}`}>
        <h2 id={`meaning-${passage.id}`} style={HEADING}>In plain words</h2>
        <p style={PROSE}>{passage.meaning}</p>
      </section>
      <section aria-labelledby={`background-${passage.id}`}>
        <h2 id={`background-${passage.id}`} style={HEADING}>Background</h2>
        <p style={PROSE}>{passage.context}</p>
        <p data-aura-words style={{ ...typography.caption, marginTop: spacing.md }}>Written by Aura, like the meaning above. Neither is part of the text.</p>
      </section>
      {second && (
        <Disclosure label="Another translation"><Quotation translation={second} /></Disclosure>
      )}
      <Disclosure label="Source">
        {[translation, ...(second ? [second] : [])].map((t) => <p key={t.translator} style={{ ...typography.body, color: tokens.textSecondary, overflowWrap: 'anywhere' }}>{t.source.edition}, {t.source.page}.</p>)}
        <p style={typography.caption}>Believed to be in the public domain. Not yet legally checked.</p>
      </Disclosure>
    </article>
  );
}

const HEADING: React.CSSProperties = { ...typography.bodyStrong, margin: 0, fontSize: rem(15) };
const PROSE: React.CSSProperties = { ...typography.body, margin: `${spacing.xs}px 0 0`, fontSize: rem(16), lineHeight: 1.6, color: tokens.textPrimary };

function Quotation({ translation, speakers, large = false }: { translation: ReadingPassage['translation']; speakers?: readonly string[]; large?: boolean }) {
  return (
    <figure data-quotation style={{ margin: 0, paddingLeft: spacing.lg, borderLeft: `3px solid ${tokens.traditional}` }}>
      <blockquote style={{ margin: 0, fontFamily: large ? 'var(--as-title-font, inherit)' : 'inherit', fontSize: rem(large ? 20 : 16), lineHeight: 1.5, color: tokens.textPrimary }}>
        {translation.text.split(' / ').map((line, i) => (
          <span key={i} style={{ display: 'block', marginTop: i > 0 ? (speakers ? spacing.md : 4) : 0 }}>
            {speakers?.[i] && <span data-speaker style={{ ...typography.caption, display: 'block', fontFamily: 'var(--as-font-body)', fontStyle: 'italic', marginBottom: 2 }}>{speakers[i]}</span>}
            {line}
          </span>
        ))}
      </blockquote>
      <figcaption style={{ ...typography.caption, marginTop: spacing.sm }}>Translated by {translation.translator}</figcaption>
    </figure>
  );
}

function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details style={{ borderTop: `1px solid ${tokens.borderSubtle}`, marginBottom: -spacing.xxl }}>
      <summary style={{ ...typography.bodyStrong, minHeight: 48, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', listStyle: 'none' }}>
        {label}<span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
      </summary>
      <div style={{ display: 'grid', gap: spacing.sm, paddingBottom: spacing.lg }}>{children}</div>
    </details>
  );
}

function EveningSetting({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <section data-evening-setting style={{ display: 'flex', alignItems: 'center', gap: spacing.lg, borderTop: `1px solid ${tokens.borderSubtle}`, paddingTop: spacing.lg }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 id="evening-reading" style={{ ...typography.bodyStrong, margin: 0, fontSize: rem(15) }}>An evening reading on Home</h2>
        <p style={{ ...typography.body, marginTop: 2, color: tokens.textSecondary }}>One quiet line in the evening. No reminders.</p>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-labelledby="evening-reading" onClick={() => onChange(!on)} style={{ minWidth: 64, minHeight: 44, borderRadius: 22, border: `1px solid ${on ? tokens.accent : tokens.borderDefault}`, background: on ? tokens.accent : 'transparent', color: on ? tokens.onAccent : tokens.textPrimary, fontFamily: 'inherit', fontSize: rem(14), fontWeight: 600, cursor: 'pointer' }}>{on ? 'On' : 'Off'}</button>
    </section>
  );
}

function Draft() {
  return <p data-draft style={typography.caption}>Draft for review. Not yet checked by a specialist, and not part of any release.</p>;
}

/** Home, in the evening, for someone who asked for it: one line that opens the passage. Nothing otherwise. */
export function EveningReading({ account, onOpen }: { account: string; onOpen: () => void }) {
  const [choice] = useSessionState<WisdomChoice | null>(() => readWisdomChoice(account));
  if (!choice?.evening) return null;
  return (
    <button type="button" data-evening-reading onClick={onOpen} style={{ display: 'flex', alignItems: 'center', gap: spacing.md, width: '100%', minHeight: 52, padding: `${spacing.sm}px 0`, border: 'none', background: 'transparent', color: tokens.textSecondary, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', fontSize: rem(14) }}>
      <Icon name="wisdom" size={20} />
      <span style={{ flex: 1, minWidth: 0 }}>An evening reading from the {TRADITION_NAME[choice.tradition]}</span>
      <Icon name="chevronRight" size={18} />
    </button>
  );
}
