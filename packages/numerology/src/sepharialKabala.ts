/**
 * AURA-NUM-05-I1 -- Sepharial Kabala calculation methods (calculation only).
 *
 * Scope: three methods reproduced from Sepharial, "The Kabala of Numbers"
 * (Rider, 1911; page references are to that edition). These are Sepharial's
 * own early-20th-century English methods. They do not represent Kabbalah
 * traditions in general, nor Hebrew gematria as practised elsewhere.
 *
 *   NUM_SEPHARIAL_AGE_YEAR_TAROT_RANGE_V1     age-year total, Tarot-range reduction
 *   NUM_SEPHARIAL_HEBRAIC_NAME_SUM_V1         plain letter-by-letter name sum
 *   NUM_SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED_V1 names-only reverse positional weighting
 *
 * Owner decisions applied (AURA_NUM_03_DECISION_SHEET.md section C):
 * - D1  Tarot-range reduction is a RECONSTRUCTED rule (see tarotRange). The
 *       source states only that 23 "will be equal to 1" (p. 133). Repeated
 *       subtraction above 25 is an extrapolation: no source example exceeds 25.
 * - D2  Results are bare numbers 1-22 (Sepharial numbers the Fool 22). No
 *       card titles, meanings or descriptions are produced.
 * - D3  The p. 30 unit-value table, letter by letter. TH/TZ/PH are NOT merged;
 *       a SEPHARIAL_DIGRAPH_NOT_MERGED warning lists each occurrence.
 * - D4  Names only (ch. VI). No Sun-position key. A hyphenated component is
 *       one word; hyphens and apostrophes take no position.
 * - D5  Age = selected year - birth year.
 * - D7  No interpretation tables.
 *
 * The existing NUM_SEPHARIAL_AGE_YEAR_ARITHMETIC_V1 (sepharial.ts) is
 * unchanged. Known source discrepancies are not special-cased: Hickman
 * (p. 131, source adds 30 not 29) and Milton's 1712 = 13 (p. 40; digit sum 11).
 */
import { NumerologyInputError } from './errors';
import { assertSupportedYear, extractDigits, reduceToDigitalRoot } from './core';
import { enumerateLetters, normalizeName, letterExpression, type LetterValue } from './names';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { CalculationStep, ReducedNumerologyResult, ValidationWarning } from './types';

export const SEPHARIAL_SOURCE = 'Sepharial, The Kabala of Numbers (Rider, 1911)' as const;

/** p. 30 unit values. 9 has no letter. Differs from the Chaldean table (e.g. C=2, H=8, X=6). */
export const SEPHARIAL_HEBRAIC_UNIT_VALUES: Readonly<Record<string, number>> = (() => {
  const groups: Record<number, string> = { 1: 'AIJQY', 2: 'BCKR', 3: 'GLS', 4: 'DMT', 5: 'EN', 6: 'UVWX', 7: 'OZ', 8: 'FHP' };
  const map: Record<string, number> = {};
  for (const [v, letters] of Object.entries(groups)) for (const l of letters) map[l] = Number(v);
  return Object.freeze(map);
})();

export const SEPHARIAL_DIGRAPHS: readonly string[] = ['TH', 'TZ', 'PH'];

export interface TarotRangeReduction {
  compoundTotal: number;
  /** 1-22. */
  reducedValue: number;
  /** e.g. [1868, 23, 1] or [38, 11]. */
  reductionChain: number[];
  digitSumApplied: boolean;
  subtractionApplied: boolean;
  steps: CalculationStep[];
}

/**
 * Reconstructed Tarot-range reduction (D1):
 *   1. n <= 22 -> n.
 *   2. otherwise s = digit sum of n (one pass);
 *   3. while s > 22, s = s - 22 (extrapolated beyond the source's maximum of 25).
 */
export function tarotRange(n: number, label = 'Tarot-range reduction'): TarotRangeReduction {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) {
    throw new NumerologyInputError('INVALID_NUMBER', 'Tarot-range reduction needs a positive safe integer', { value: n });
  }
  const steps: CalculationStep[] = [];
  const chain = [n];
  if (n <= 22) {
    steps.push({ label, expression: `${n} is 22 or less, kept`, result: n });
    return { compoundTotal: n, reducedValue: n, reductionChain: chain, digitSumApplied: false, subtractionApplied: false, steps };
  }
  const digits = extractDigits(n);
  let s = digits.reduce((a, b) => a + b, 0);
  chain.push(s);
  steps.push({ label: `${label}: digit sum`, expression: `${digits.join(' + ')} = ${s}`, result: s });
  let subtracted = false;
  while (s > 22) {
    const next = s - 22;
    steps.push({ label: `${label}: subtract 22`, expression: `${s} - 22 = ${next}`, result: next });
    s = next;
    chain.push(s);
    subtracted = true;
  }
  return { compoundTotal: n, reducedValue: s, reductionChain: chain, digitSumApplied: true, subtractionApplied: subtracted, steps };
}

const SOURCE_NOTE: ValidationWarning = {
  code: 'SEPHARIAL_RECONSTRUCTED_RULE',
  message: 'Tarot-range reduction is reconstructed from Sepharial\'s worked examples (p. 133); values above 25 use an extrapolated repeat of "subtract 22"',
};

// ---------------------------------------------------------------------------
// 7.1 Age-year signature with Tarot-range reduction
// ---------------------------------------------------------------------------

export interface SepharialAgeYearTarotIntermediate {
  birthYear: number;
  selectedYear: number;
  ageAttained: number;
  combinedTotal: number;
  firstDigitSum: number;
  tarotRangeValue: number;
  subtractionApplied: boolean;
  source: { work: typeof SEPHARIAL_SOURCE; pages: string };
}

export type SepharialAgeYearTarotResult = ReducedNumerologyResult<{ birthYear: number; selectedYear: number }, string, SepharialAgeYearTarotIntermediate>;

export function calculateSepharialAgeYearTarotRange(birthYear: number, selectedYear: number): SepharialAgeYearTarotResult {
  assertSupportedYear(birthYear, 'birth year');
  assertSupportedYear(selectedYear, 'selected year');
  if (selectedYear < birthYear) {
    throw new NumerologyInputError('INVALID_AGE_YEAR', 'selected year must not precede the birth year', { birthYear, selectedYear });
  }
  const ageAttained = selectedYear - birthYear;
  const combinedTotal = selectedYear + ageAttained;
  const digits = extractDigits(combinedTotal);
  const firstDigitSum = digits.reduce((a, b) => a + b, 0);
  const t = tarotRange(combinedTotal);
  return {
    methodId: METHOD_IDS.SEPHARIAL_AGE_YEAR_TAROT_RANGE,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'SEPHARIAL',
    input: { birthYear, selectedYear },
    normalizedInput: `birth ${birthYear}; selected ${selectedYear}`,
    intermediate: {
      birthYear,
      selectedYear,
      ageAttained,
      combinedTotal,
      firstDigitSum,
      tarotRangeValue: t.reducedValue,
      subtractionApplied: t.subtractionApplied,
      source: { work: SEPHARIAL_SOURCE, pages: '40, 130-133' },
    },
    compoundTotal: t.compoundTotal,
    reducedValue: t.reducedValue,
    reductionChain: t.reductionChain,
    steps: [
      { label: 'Age attained', expression: `${selectedYear} - ${birthYear} = ${ageAttained}`, result: ageAttained },
      { label: 'Age-year total', expression: `${selectedYear} + ${ageAttained} = ${combinedTotal}`, result: combinedTotal },
      ...t.steps,
    ],
    warnings: [SOURCE_NOTE],
  };
}

// ---------------------------------------------------------------------------
// Shared name handling (D3, D4)
// ---------------------------------------------------------------------------

interface PreparedComponent {
  text: string;
  letterValues: LetterValue[];
}

function prepareName(name: string): { original: string; normalized: string; components: PreparedComponent[]; warnings: ValidationWarning[]; digraphs: string[] } {
  const n = normalizeName(name);
  const digraphs: string[] = [];
  const components = n.components.map((c) => {
    for (const dg of SEPHARIAL_DIGRAPHS) {
      // Digraphs are looked for within the letters of one component (hyphens and apostrophes ignored).
      let from = 0;
      for (;;) {
        const at = c.letters.indexOf(dg, from);
        if (at < 0) break;
        digraphs.push(`${dg} in ${c.normalized}`);
        from = at + 1;
      }
    }
    return { text: c.normalized, letterValues: enumerateLetters(c.letters, SEPHARIAL_HEBRAIC_UNIT_VALUES) };
  });
  const warnings = [...n.warnings];
  if (digraphs.length) {
    warnings.push({
      code: 'SEPHARIAL_DIGRAPH_NOT_MERGED',
      message: `letters counted one by one; possible digraphs not merged: ${digraphs.join(', ')}`,
    });
  }
  return { original: n.original, normalized: n.normalized, components, warnings, digraphs };
}

// ---------------------------------------------------------------------------
// 7.2 Hebraic plain name sum
// ---------------------------------------------------------------------------

export interface SepharialHebraicSumIntermediate {
  components: { text: string; letterValues: LetterValue[]; total: number }[];
  letterTotal: number;
  tarotRangeValue: number;
  digitalRoot: number;
  digraphsNotMerged: string[];
  source: { work: typeof SEPHARIAL_SOURCE; pages: string };
}

export type SepharialHebraicSumResult = ReducedNumerologyResult<string, string, SepharialHebraicSumIntermediate>;

export function calculateSepharialHebraicNameSum(name: string): SepharialHebraicSumResult {
  const p = prepareName(name);
  const components = p.components.map((c) => ({ ...c, total: c.letterValues.reduce((a, b) => a + b.value, 0) }));
  const letterTotal = components.reduce((a, c) => a + c.total, 0);
  const t = tarotRange(letterTotal);
  const steps: CalculationStep[] = components.map((c) => ({
    label: `Letters of ${c.text} (${letterExpression(c.letterValues)})`,
    expression: `${c.letterValues.map((v) => v.value).join(' + ')} = ${c.total}`,
    result: c.total,
  }));
  if (components.length > 1) {
    steps.push({ label: 'Sum all components', expression: `${components.map((c) => c.total).join(' + ')} = ${letterTotal}`, result: letterTotal });
  }
  steps.push(...t.steps);
  return {
    methodId: METHOD_IDS.SEPHARIAL_HEBRAIC_NAME_SUM,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'SEPHARIAL',
    input: p.original,
    normalizedInput: p.normalized,
    intermediate: {
      components,
      letterTotal,
      tarotRangeValue: t.reducedValue,
      digitalRoot: reduceToDigitalRoot(letterTotal).reducedValue,
      digraphsNotMerged: p.digraphs,
      source: { work: SEPHARIAL_SOURCE, pages: '30, 63, 67' },
    },
    compoundTotal: t.compoundTotal,
    reducedValue: t.reducedValue,
    reductionChain: t.reductionChain,
    steps,
    warnings: t.digitSumApplied ? [...p.warnings, SOURCE_NOTE] : p.warnings,
  };
}

// ---------------------------------------------------------------------------
// 7.3 Reverse positional weighting (names only)
// ---------------------------------------------------------------------------

export interface WeightedLetter {
  letter: string;
  value: number;
  weight: number;
  product: number;
}

export interface SepharialReverseWeightedIntermediate {
  components: { text: string; letters: WeightedLetter[]; weightedTotal: number; componentValue: number; chain: number[] }[];
  signatureTotal: number;
  signatureValue: number;
  digraphsNotMerged: string[];
  source: { work: typeof SEPHARIAL_SOURCE; pages: string };
}

export type SepharialReverseWeightedResult = ReducedNumerologyResult<string, string, SepharialReverseWeightedIntermediate>;

export function calculateSepharialHebraicReverseWeighted(name: string): SepharialReverseWeightedResult {
  const p = prepareName(name);
  const steps: CalculationStep[] = [];
  let anyDigitSum = false;
  const components = p.components.map((c) => {
    const n = c.letterValues.length;
    const letters: WeightedLetter[] = c.letterValues.map((lv, i) => {
      const weight = n - i;
      return { letter: lv.letter, value: lv.value, weight, product: lv.value * weight };
    });
    const weightedTotal = letters.reduce((a, l) => a + l.product, 0);
    steps.push({
      label: `Weighted letters of ${c.text} (value × position from the end)`,
      expression: `${letters.map((l) => `${l.value}×${l.weight}`).join(' + ')} = ${weightedTotal}`,
      result: weightedTotal,
    });
    const t = tarotRange(weightedTotal, `Reduce ${c.text}`);
    anyDigitSum ||= t.digitSumApplied;
    steps.push(...t.steps);
    return { text: c.text, letters, weightedTotal, componentValue: t.reducedValue, chain: t.reductionChain };
  });
  const signatureTotal = components.reduce((a, c) => a + c.componentValue, 0);
  if (components.length > 1) {
    steps.push({ label: 'Sum component values', expression: `${components.map((c) => c.componentValue).join(' + ')} = ${signatureTotal}`, result: signatureTotal });
  }
  const sig = tarotRange(signatureTotal, 'Reduce signature');
  anyDigitSum ||= sig.digitSumApplied;
  steps.push(...sig.steps);
  return {
    methodId: METHOD_IDS.SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'SEPHARIAL',
    input: p.original,
    normalizedInput: p.normalized,
    intermediate: {
      components,
      signatureTotal,
      signatureValue: sig.reducedValue,
      digraphsNotMerged: p.digraphs,
      source: { work: SEPHARIAL_SOURCE, pages: '30, 38-39, 62-64' },
    },
    compoundTotal: signatureTotal,
    reducedValue: sig.reducedValue,
    reductionChain: sig.reductionChain,
    steps,
    warnings: anyDigitSum ? [...p.warnings, SOURCE_NOTE] : p.warnings,
  };
}
