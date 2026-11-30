/**
 * AURA-NUM-02 -- typed input errors for the numerology core.
 *
 * Every rejection is explicit: the core never silently drops, transliterates
 * or repairs an input it does not support.
 */
export type NumerologyErrorCode =
  | 'INVALID_TYPE'
  | 'EMPTY_INPUT'
  | 'INPUT_TOO_LONG'
  | 'UNSUPPORTED_CHARACTER'
  | 'INVALID_NAME_STRUCTURE'
  | 'INVALID_NUMBER'
  | 'INVALID_DATE'
  | 'YEAR_OUT_OF_RANGE'
  | 'RANGE_TOO_LARGE'
  | 'INVALID_RANGE'
  | 'INVALID_AGE_YEAR'
  | 'INVALID_METHOD';

export class NumerologyInputError extends Error {
  readonly code: NumerologyErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: NumerologyErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'NumerologyInputError';
    this.code = code;
    this.details = details;
  }
}
