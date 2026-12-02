/**
 * AURA-NUM-03-I2 -- SYNTHETIC fixtures for tests and local layout preview.
 *
 * Every string is placeholder text ("Sample … for layout testing"). These are
 * not interpretations and are never publishable: each entry is marked
 * `synthetic: true`, which the publication gates always reject, and a
 * PREVIEW catalog refuses to build when NODE_ENV is production.
 *
 * Deliberately NOT exported from the package index. The web app reaches this
 * file only through a development-only dynamic import (see
 * apps/web/components/NumerologyView.tsx), which production builds remove.
 *
 * Like the real library, meanings are shared by number within a tradition
 * (Pythagorean positions share text; the Indian Name Number shares the Birth
 * Number text), so the reading's de-duplication can be exercised.
 */
import { READING_METHOD_IDS, type InterpretationEntry, type ReadingMethodId } from './types';

export const SYNTHETIC_FIXTURE_MARKER = 'SYNTHETIC_NUMEROLOGY_FIXTURE_V1';

const INDIAN_PLANETS = ['Sun', 'Moon', 'Jupiter', 'Rahu', 'Mercury', 'Venus', 'Ketu', 'Saturn', 'Mars'];

const POSITION: Record<ReadingMethodId, string> = {
  NUM_INDIAN_PSYCHIC_V1: 'Birth Number',
  NUM_INDIAN_DESTINY_V1: 'Destiny Number',
  NUM_INDIAN_NAME_CHALDEAN_DIRECT_V1: 'Name Number',
  NUM_PYTHAGOREAN_LIFE_PATH_V1: 'Life Path',
  NUM_PYTHAGOREAN_EXPRESSION_V1: 'Expression Number',
  NUM_PYTHAGOREAN_VOWEL_V1: 'Vowel Number',
  NUM_PYTHAGOREAN_CONSONANT_V1: 'Consonant Number',
};

/** Which shared body a method uses: Indian Birth and Name share one, Destiny has its own, Pythagorean share one. */
function bodyGroup(m: ReadingMethodId): string {
  if (m === 'NUM_INDIAN_DESTINY_V1') return 'Indian destiny';
  if (m.startsWith('NUM_INDIAN_')) return 'Indian single-number';
  return 'Pythagorean';
}

function entry(methodId: ReadingMethodId, value: number): InterpretationEntry {
  const tradition = methodId.startsWith('NUM_INDIAN_') ? 'INDIAN' : 'MODERN_PYTHAGOREAN';
  const group = bodyGroup(methodId);
  const label = `${POSITION[methodId]} ${value}`;
  return {
    id: `SYNTHETIC:${methodId}:${value}`,
    methodId,
    value,
    tradition,
    title: label,
    summary: `Sample summary for ${label}, for layout testing only. ${SYNTHETIC_FIXTURE_MARKER}.`,
    themes: [`Sample ${group} theme A for ${value}`, `Sample ${group} theme B for ${value}`, `Sample ${group} theme C for ${value}`],
    strengths: [`Sample ${group} strength A for ${value}`, `Sample ${group} strength B for ${value}`],
    challenges: [`Sample ${group} reflection A for ${value}`, `Sample ${group} reflection B for ${value}`],
    planetLabel: tradition === 'INDIAN' ? `${INDIAN_PLANETS[value - 1]} (in the Indian numerology planet table)` : null,
    sourceIds: ['SYNTHETIC'],
    evidenceLevel: 'SOURCE_INSPECTED',
    contentRevision: 'SYNTHETIC',
    synthetic: true,
    gates: {
      reviewStatus: 'APPROVED',
      editorialApproval: { by: 'SYNTHETIC_FIXTURE', date: '2026-01-01', entryId: `SYNTHETIC:${methodId}:${value}`, decision: 'APPROVED', role: 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW', basis: 'SYNTHETIC_FIXTURE' },
      licensingApproval: { by: 'SYNTHETIC_FIXTURE', date: '2026-01-01', entryId: `SYNTHETIC:${methodId}:${value}`, decision: 'APPROVED', role: 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE', basis: 'SYNTHETIC_FIXTURE' },
      sourceVerification: 'NOT_REQUIRED',
      publicationClearance: 'NOT_REQUIRED',
    },
  };
}

export const SYNTHETIC_INTERPRETATIONS: readonly InterpretationEntry[] = READING_METHOD_IDS.flatMap((m) =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((v) => entry(m, v))
);

export const SYNTHETIC_CONTENT_VERSION = 'NUM_CONTENT_SYNTHETIC_PREVIEW' as const;
