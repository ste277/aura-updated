'use client';

/**
 * AURA-NUM-03-I2 -- the personal numerology reading (presentation only).
 *
 * Everything shown comes from lib/numerologyReading.ts (built from the NUM-02
 * engine via the I1 profile, plus a gated interpretation catalog). This file
 * writes no description of what any number means. Its own copy is limited to
 * section framing, calculation facts and neutral availability messages.
 *
 * Rules (53015 design):
 *  - Traditions stay separate; no combined numbers, scores or percentages.
 *  - Planet labels appear on Indian cards only; Western planets are named only
 *    in the methodology explainer.
 *  - A meaning shared by several positions is shown once.
 *  - Unavailable descriptions say so plainly; an empty reading is never
 *    presented as a finished one.
 *  - Author names appear only in Sources (R4).
 */
import React from 'react';
import * as theme from './theme';
import { spacing, typography } from './theme';
import { SurfaceCard } from './ui';
import {
  POSITION_BASIS,
  POSITION_LABELS,
  SOURCE_LABELS,
  type MeaningGroup,
  type ReadingModel,
  type ReadingPosition,
  type ReadingPositionKey,
} from '../lib/numerologyReading';

export const UNAVAILABLE_TEXT = 'A description for this number isn’t available yet. It will appear here once it has been reviewed.';

const anchorId = (k: ReadingPositionKey) => `num-reading-${k.toLowerCase().replace('_', '-')}`;

export interface NumerologyReadingProps {
  model: ReadingModel;
  /** Shown above the name-based sections when two names calculated. */
  nameOptions: { index: number; label: string }[];
  onSelectName: (index: number) => void;
}

export function NumerologyReading({ model, nameOptions, onSelectName }: NumerologyReadingProps) {
  const hasAny = model.availability !== 'NONE';
  return (
    <div data-testid="num-reading" data-content-version={model.contentVersion} data-availability={model.availability} style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, minWidth: 0, overflowWrap: 'anywhere' }}>
      <Overview model={model} />

      {nameOptions.length > 1 && model.nameIndex != null && (
        <div role="group" aria-label="Name used for name-based numbers" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
          <p style={{ ...typography.meta, width: '100%' }}>Name-based numbers use:</p>
          {nameOptions.map((o) => (
            <button
              key={o.index}
              type="button"
              aria-pressed={o.index === model.nameIndex}
              onClick={() => onSelectName(o.index)}
              style={chipStyle(o.index === model.nameIndex)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}

      {model.indian.length > 0 && (
        <section aria-labelledby="num-reading-indian" style={sectionStyle}>
          <div>
            <h2 id="num-reading-indian" style={typography.sectionTitle}>Indian tradition</h2>
            <p style={{ ...typography.meta, marginTop: 4 }}>
              Three numbers, each read on its own: the Birth Number from the day you were born, the Destiny Number from your full birth date, and the Name Number from a name, using the Chaldean letter values.
            </p>
          </div>
          {model.indian.map((p) =>
            p.key === 'NAME' && model.nameSharesBirthMeaning ? (
              <SharedMeaningCard key={p.key} position={p} sharedWith="Birth Number" />
            ) : (
              <MeaningCard key={p.key} entryPosition={p} />
            )
          )}
        </section>
      )}

      {model.pythagorean.length > 0 && (
        <section aria-labelledby="num-reading-pythagorean" style={sectionStyle}>
          <div>
            <h2 id="num-reading-pythagorean" style={typography.sectionTitle}>Pythagorean tradition</h2>
            <p style={{ ...typography.meta, marginTop: 4 }}>
              A separate, modern Western method with its own letter values. When several of your numbers share a meaning, it is shown once.
            </p>
          </div>
          {model.pythagoreanGroups.map((g) => (
            <PythagoreanGroupCard key={g.positions.map((p) => p.key).join('-')} group={g} />
          ))}
        </section>
      )}

      <SideBySide model={model} />

      {hasAny && model.reflections.length > 0 && (
        <section aria-labelledby="num-reading-reflect" style={sectionStyle}>
          <h2 id="num-reading-reflect" style={typography.sectionTitle}>Things to reflect on</h2>
          <SurfaceCard>
            <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              {model.reflections.map((r) => (
                <li key={r.from} style={typography.body}>
                  {r.text}
                  <span style={{ ...typography.caption, display: 'block' }}>From your {POSITION_LABELS[r.from]}</span>
                </li>
              ))}
            </ul>
          </SurfaceCard>
        </section>
      )}

      <SourcesAndLimits model={model} />
    </div>
  );
}

function Overview({ model }: { model: ReadingModel }) {
  return (
    <section aria-labelledby="num-reading-overview" style={sectionStyle}>
      <h2 id="num-reading-overview" style={typography.sectionTitle}>Your numbers at a glance</h2>
      {model.availability === 'NONE' && (
        <p data-testid="num-reading-pending" style={{ ...typography.body, color: theme.colors.textSecondary }}>
          Descriptions of these numbers are still being reviewed, so this isn’t a full reading yet. Your numbers and how each was calculated are shown below.
        </p>
      )}
      {model.availability === 'PARTIAL' && (
        <p data-testid="num-reading-partial" style={typography.meta}>
          Some descriptions are still being reviewed and aren’t shown yet.
        </p>
      )}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 112px), 1fr))', gap: spacing.sm }}>
        {model.overview.map((p) => (
          <li key={p.key} style={{ minWidth: 0 }}>
            <a href={`#${anchorId(p.key)}`} data-overview={p.key} style={overviewChipStyle}>
              {/* 53018: the chip names the number and what it is based on; its description lives once, on its card. */}
              <span style={{ ...typography.bodyStrong, display: 'block', overflowWrap: 'anywhere' }}>
                {p.label} <span style={{ fontSize: '1.4em', fontWeight: 900 }}>{p.value}</span>
              </span>
              <span style={{ ...typography.caption, display: 'block', overflowWrap: 'anywhere' }}>
                {p.tradition === 'INDIAN' ? 'Indian' : 'Pythagorean'} · {POSITION_BASIS[p.key]}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MeaningCard({ entryPosition }: { entryPosition: ReadingPosition }) {
  const e = entryPosition.entry;
  const p = entryPosition;
  return (
    <SurfaceCard>
      <div id={anchorId(p.key)} role="group" aria-label={`${p.label} ${p.value}`} data-reading-position={p.key} data-value={p.value} data-entry-id={e?.id ?? ''} style={cardInnerStyle}>
        <p style={typography.caption}>{p.tradition === 'INDIAN' ? 'Indian tradition' : 'Pythagorean tradition'} · {POSITION_BASIS[p.key]}</p>
        <h3 style={{ ...typography.cardTitle, margin: 0, overflowWrap: 'anywhere' }}>
          {p.label} <span style={{ fontSize: '1.5em', fontWeight: 900 }}>{p.value}</span>
        </h3>
        {e?.planetLabel && <p data-planet-label style={{ ...typography.meta, color: theme.colors.traditional }}>{e.planetLabel}</p>}
        {e ? <EntryBody entry={e} /> : <Unavailable describable={p.describable} />}
      </div>
    </SurfaceCard>
  );
}

function SharedMeaningCard({ position, sharedWith }: { position: ReadingPosition; sharedWith: string }) {
  return (
    <SurfaceCard>
      <div id={anchorId(position.key)} role="group" aria-label={`${position.label} ${position.value}`} data-reading-position={position.key} data-value={position.value} data-shared-with="BIRTH" style={cardInnerStyle}>
        <p style={typography.caption}>Indian tradition · {POSITION_BASIS[position.key]}</p>
        <h3 style={{ ...typography.cardTitle, margin: 0 }}>
          {position.label} <span style={{ fontSize: '1.5em', fontWeight: 900 }}>{position.value}</span>
        </h3>
        {position.entry?.planetLabel && <p data-planet-label style={{ ...typography.meta, color: theme.colors.traditional }}>{position.entry.planetLabel}</p>}
        {position.entry && <p style={typography.body}>{position.entry.summary}</p>}
        <p style={typography.meta}>
          The tradition gives this the same description as your {sharedWith} {position.value}, shown above, so it isn’t repeated here.
        </p>
      </div>
    </SurfaceCard>
  );
}

function PythagoreanGroupCard({ group }: { group: MeaningGroup }) {
  const first = group.positions[0];
  const e = group.entry;
  const names = group.positions.map((p) => p.label);
  const title = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return (
    <SurfaceCard>
      <div id={anchorId(first.key)} role="group" aria-label={`${title} ${group.value}`} data-reading-group={group.positions.map((p) => p.key).join(' ')} data-value={group.value} data-entry-id={e?.id ?? ''} style={cardInnerStyle}>
        {group.positions.slice(1).map((p) => (
          <span key={p.key} id={anchorId(p.key)} />
        ))}
        <p style={typography.caption}>Pythagorean tradition</p>
        <h3 style={{ ...typography.cardTitle, margin: 0, overflowWrap: 'anywhere' }}>
          <span style={{ fontSize: '1.5em', fontWeight: 900 }}>{group.value}</span> · your {title}
        </h3>
        {e ? (
          <>
            {group.positions.length > 1 ? (
              <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {group.positions.map((p) => (
                  <li key={p.key} style={typography.body}>{p.entry?.summary}</li>
                ))}
              </ul>
            ) : (
              <p style={typography.body}>{e.summary}</p>
            )}
            <EntryBody entry={e} hideSummary />
          </>
        ) : (
          <Unavailable describable={first.describable} />
        )}
      </div>
    </SurfaceCard>
  );
}

function EntryBody({ entry, hideSummary = false }: { entry: NonNullable<ReadingPosition['entry']>; hideSummary?: boolean }) {
  return (
    <>
      {!hideSummary && <p style={typography.body}>{entry.summary}</p>}
      {entry.themes.length > 0 && (
        <ul aria-label="Themes" style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {entry.themes.map((t) => (
            <li key={t} style={typography.body}>{t}</li>
          ))}
        </ul>
      )}
      {(entry.strengths.length > 0 || entry.challenges.length > 0) && (
        <details>
          <summary style={summaryStyle}>Strengths and things to reflect on</summary>
          {entry.strengths.length > 0 && (
            <>
              <p style={{ ...typography.bodyStrong, marginTop: 8 }}>Strengths</p>
              <ul style={listStyle}>
                {entry.strengths.map((t) => (
                  <li key={t} style={typography.body}>{t}</li>
                ))}
              </ul>
            </>
          )}
          {entry.challenges.length > 0 && (
            <>
              <p style={{ ...typography.bodyStrong, marginTop: 8 }}>Things to reflect on</p>
              <ul style={listStyle}>
                {entry.challenges.map((t) => (
                  <li key={t} style={typography.body}>{t}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
    </>
  );
}

export const NOT_DESCRIBED_TEXT = 'Traditions don’t describe a total of 0, so there is no description for this number.';

function Unavailable({ describable = true }: { describable?: boolean }) {
  return describable ? (
    <p data-unavailable style={{ ...typography.meta, color: theme.colors.textSecondary }}>
      {UNAVAILABLE_TEXT}
    </p>
  ) : (
    <p data-not-described style={{ ...typography.meta, color: theme.colors.textSecondary }}>
      {NOT_DESCRIBED_TEXT}
    </p>
  );
}

function SideBySide({ model }: { model: ReadingModel }) {
  const rows = [...model.indian, ...model.pythagorean];
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="num-reading-compare" style={sectionStyle}>
      <h2 id="num-reading-compare" style={typography.sectionTitle}>Traditions side by side</h2>
      <SurfaceCard>
        <div style={{ overflowX: 'auto', minWidth: 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <caption style={{ ...typography.meta, textAlign: 'left', paddingBottom: 8 }}>
              Traditions calculate differently and can give different numbers. Aura shows each on its own terms and doesn’t combine them.
            </caption>
            <thead>
              <tr>
                <th scope="col" style={thStyle}>Number</th>
                <th scope="col" style={thStyle}>Based on</th>
                <th scope="col" style={{ ...thStyle, textAlign: 'right' }}>Yours</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.key}>
                  <th scope="row" style={tdStyle}>
                    {p.label}
                    <span style={{ ...typography.caption, display: 'block', fontWeight: 400 }}>{p.tradition === 'INDIAN' ? 'Indian' : 'Pythagorean'}</span>
                  </th>
                  <td style={tdStyle}>{POSITION_BASIS[p.key]}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 900, fontSize: '1.2em' }}>{p.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details style={{ marginTop: spacing.sm }}>
          <summary style={summaryStyle}>About planets in each tradition</summary>
          <p style={{ ...typography.body, marginTop: 8 }}>
            Indian cards name a planet from the Indian numerology planet table, which links 4 with Rahu and 7 with Ketu. Western numerology links 4 and 7 with Uranus and Neptune instead. Aura keeps the two systems apart and doesn’t treat either as the basis of a description.
          </p>
        </details>
      </SurfaceCard>
    </section>
  );
}

function SourcesAndLimits({ model }: { model: ReadingModel }) {
  return (
    <section aria-labelledby="num-reading-sources" style={sectionStyle}>
      <h2 id="num-reading-sources" style={typography.sectionTitle}>Sources and limits</h2>
      <SurfaceCard>
        <p style={typography.body}>
          Numerology is a traditional interpretive practice, not a scientific method. These are traditional associations to reflect on, not facts about you or forecasts. Please don’t use them for decisions about health, money, relationships or legal matters.
        </p>
        <p style={{ ...typography.meta, marginTop: 8 }}>Different names or spellings give different numbers; no name is more correct than another.</p>
        {model.sourceIds.length > 0 && (
          <details style={{ marginTop: spacing.sm }}>
            <summary style={summaryStyle}>Sources for these descriptions</summary>
            <ul style={listStyle}>
              {model.sourceIds.map((s) => (
                <li key={s} style={typography.caption}>{SOURCE_LABELS[s] ?? s}</li>
              ))}
            </ul>
          </details>
        )}
        <p style={{ ...typography.caption, marginTop: 8 }}>Content version: {model.contentVersion}</p>
      </SurfaceCard>
    </section>
  );
}

const sectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: spacing.md, minWidth: 0 };
const cardInnerStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, scrollMarginTop: 16 };
const listStyle: React.CSSProperties = { margin: '4px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 };
const summaryStyle: React.CSSProperties = { ...typography.meta, cursor: 'pointer', color: theme.colors.info, minHeight: 44, display: 'flex', alignItems: 'center' };
const thStyle: React.CSSProperties = { ...typography.caption, textAlign: 'left', padding: '6px 4px', borderBottom: `1px solid ${theme.colors.borderSubtle}` };
const tdStyle: React.CSSProperties = { ...typography.body, textAlign: 'left', padding: '8px 4px', borderBottom: `1px solid ${theme.colors.borderSubtle}`, verticalAlign: 'top', overflowWrap: 'anywhere' };
const overviewChipStyle: React.CSSProperties = {
  display: 'block',
  minHeight: 44,
  padding: '8px 10px',
  borderRadius: 12,
  border: `1px solid ${theme.colors.borderDefault}`,
  color: theme.colors.textPrimary,
  textDecoration: 'none',
  boxSizing: 'border-box',
};
function chipStyle(selected: boolean): React.CSSProperties {
  return {
    minHeight: 44,
    padding: '0 14px',
    borderRadius: 22,
    border: `1px solid ${selected ? theme.colors.accentBorder : theme.colors.borderDefault}`,
    background: selected ? theme.colors.accentDim : 'transparent',
    color: theme.colors.textPrimary,
    fontSize: 14,
    fontWeight: 700,
    cursor: 'pointer',
  };
}
