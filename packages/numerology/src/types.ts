/**
 * AURA-NUM-02 -- shared result and trace types.
 *
 * Every result carries enough information to reproduce it by hand: method
 * identifier + version, the original input, the normalized input, the
 * intermediate values and an ordered list of arithmetic steps.
 */
import type { MethodId, Tradition, NUMEROLOGY_METHOD_VERSION } from './provenance';

export interface GregorianDate {
  year: number;
  /** 1-12 */
  month: number;
  /** 1-31, validated against the month and Gregorian leap-year rule. */
  day: number;
}

export interface CalculationStep {
  label: string;
  /** Plain arithmetic, e.g. "3 + 7 = 10". */
  expression: string;
  result: number | string;
}

export interface ValidationWarning {
  code: string;
  message: string;
}

/** A digital-root reduction. `reductionChain` starts with the compound total and ends with the reduced value. */
export interface Reduction {
  compoundTotal: number;
  reducedValue: number;
  reductionChain: number[];
}

export interface NumerologyResult<TInput, TNormalized, TIntermediate> {
  methodId: MethodId;
  methodVersion: typeof NUMEROLOGY_METHOD_VERSION;
  tradition: Tradition;
  input: TInput;
  normalizedInput: TNormalized;
  intermediate: TIntermediate;
  steps: CalculationStep[];
  warnings: ValidationWarning[];
}

/** A result that ends in a compound total and a digital root. */
export interface ReducedNumerologyResult<TInput, TNormalized, TIntermediate>
  extends NumerologyResult<TInput, TNormalized, TIntermediate>,
    Reduction {}
