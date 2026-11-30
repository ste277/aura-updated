/**
 * AURA-NUM-02 -- Lo Shu birth-date grid (modern convention).
 *
 * This is the modern popular "birth-date grid": the digits of a Gregorian
 * birth date are placed on the fixed Lo Shu arrangement below. It is NOT the
 * historical Lo Shu magic square as a mathematical object, and no psychic,
 * destiny or other derived numbers are inserted. Zero has no cell and is
 * excluded. Absent digits are reported as data only -- never as deficiencies.
 *
 *   4 9 2
 *   3 5 7
 *   8 1 6
 */
import { dateDigitString, formatIsoDate, validateGregorianDate } from './core';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { GregorianDate, NumerologyResult } from './types';

export const LO_SHU_LAYOUT: readonly (readonly number[])[] = [
  [4, 9, 2],
  [3, 5, 7],
  [8, 1, 6],
];

export type LoShuLineType = 'ROW' | 'COLUMN' | 'DIAGONAL';

export const LO_SHU_LINES: readonly { type: LoShuLineType; digits: readonly number[] }[] = [
  { type: 'ROW', digits: [4, 9, 2] },
  { type: 'ROW', digits: [3, 5, 7] },
  { type: 'ROW', digits: [8, 1, 6] },
  { type: 'COLUMN', digits: [4, 3, 8] },
  { type: 'COLUMN', digits: [9, 5, 1] },
  { type: 'COLUMN', digits: [2, 7, 6] },
  { type: 'DIAGONAL', digits: [4, 5, 6] },
  { type: 'DIAGONAL', digits: [2, 5, 8] },
];

export interface LoShuIntermediate {
  /** Zero-padded YYYYMMDD. */
  digitSource: string;
  zerosExcluded: number;
  /** Occurrence count for each digit 1-9. */
  counts: Record<number, number>;
  /** Counts laid out in the fixed 3x3 arrangement. */
  grid: { digit: number; count: number }[][];
  present: number[];
  absent: number[];
  repeated: { digit: number; count: number }[];
  completeLines: { type: LoShuLineType; digits: number[] }[];
}

export type LoShuResult = NumerologyResult<GregorianDate, string, LoShuIntermediate>;

export function calculateLoShuGrid(birthDate: GregorianDate): LoShuResult {
  const date = validateGregorianDate(birthDate);
  const digitSource = dateDigitString(date);
  const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
  let zerosExcluded = 0;
  for (const ch of digitSource) {
    const d = Number(ch);
    if (d === 0) zerosExcluded++;
    else counts[d]++;
  }
  const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const present = digits.filter((d) => counts[d] > 0);
  const absent = digits.filter((d) => counts[d] === 0);
  const repeated = digits.filter((d) => counts[d] > 1).map((d) => ({ digit: d, count: counts[d] }));
  const completeLines = LO_SHU_LINES.filter((l) => l.digits.every((d) => counts[d] > 0)).map((l) => ({
    type: l.type,
    digits: [...l.digits],
  }));
  return {
    methodId: METHOD_IDS.LO_SHU_BIRTH_GRID,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'MODERN_LO_SHU_BIRTH_GRID',
    input: { ...date },
    normalizedInput: formatIsoDate(date),
    intermediate: {
      digitSource,
      zerosExcluded,
      counts,
      grid: LO_SHU_LAYOUT.map((row) => row.map((d) => ({ digit: d, count: counts[d] }))),
      present,
      absent,
      repeated,
      completeLines,
    },
    steps: [
      { label: 'Birth-date digits', expression: digitSource, result: digitSource },
      { label: 'Zeros excluded', expression: `${zerosExcluded} zero digit(s)`, result: zerosExcluded },
      {
        label: 'Counts 1-9',
        expression: digits.map((d) => `${d}:${counts[d]}`).join(' '),
        result: digits.reduce((a, d) => a + counts[d], 0),
      },
    ],
    warnings: [],
  };
}
