/**
 * AURA-NUM-03-I2 -- deterministic, versioned interpretation lookup.
 *
 * A catalog is built once from a list of entries. Every catalog is gated
 * (re-checked against every publication gate) unless mode is exactly
 * 'PREVIEW', and a PREVIEW catalog can never be built when the process runs
 * in production, whatever the caller passes (53018 R1). Duplicate keys or ids
 * never override: every entry involved is rejected and nothing is thrown, so
 * a bad generated module cannot take the page down.
 */
import { publicationFailures, type GateFailure } from './gates';
import type { InterpretationEntry, ReadingMethodId } from './types';

export type CatalogRejection = GateFailure | 'DUPLICATE_KEY' | 'DUPLICATE_ID';

export interface InterpretationCatalog {
  version: string;
  /** 'PUBLISHED' re-applies every gate; 'PREVIEW' is for synthetic fixtures outside production only. */
  mode: 'PUBLISHED' | 'PREVIEW';
  entries: ReadonlyMap<string, InterpretationEntry>;
  rejected: ReadonlyArray<{ id: string; failures: CatalogRejection[] }>;
}

export function interpretationKey(methodId: string, value: number): string {
  return `${methodId}:${value}`;
}

/** The process is in production if the real environment says so; callers can only make this stricter. */
function inProduction(requested: string | undefined): boolean {
  const real = typeof process !== 'undefined' ? process.env.NODE_ENV : undefined;
  const norm = (v: string | undefined) => (v ?? '').trim().toLowerCase();
  return norm(real) === 'production' || norm(requested) === 'production';
}

export function createInterpretationCatalog(
  entries: readonly InterpretationEntry[],
  options: { version: string; mode?: string; nodeEnv?: string | undefined }
): InterpretationCatalog {
  const preview = options.mode === 'PREVIEW';
  if (preview && inProduction(options.nodeEnv)) {
    throw new Error('Preview interpretation catalogs are not allowed in production.');
  }
  const rejected: { id: string; failures: CatalogRejection[] }[] = [];
  const keyCount = new Map<string, number>();
  const idCount = new Map<string, number>();
  for (const e of entries) {
    const k = interpretationKey(e.methodId, e.value);
    keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
    idCount.set(e.id, (idCount.get(e.id) ?? 0) + 1);
  }
  const map = new Map<string, InterpretationEntry>();
  for (const e of entries) {
    const failures: CatalogRejection[] = [];
    if ((keyCount.get(interpretationKey(e.methodId, e.value)) ?? 0) > 1) failures.push('DUPLICATE_KEY');
    if ((idCount.get(e.id) ?? 0) > 1) failures.push('DUPLICATE_ID');
    if (!preview) failures.push(...publicationFailures(e));
    if (failures.length) rejected.push({ id: e.id, failures });
    else map.set(interpretationKey(e.methodId, e.value), e);
  }
  return { version: options.version, mode: preview ? 'PREVIEW' : 'PUBLISHED', entries: map, rejected };
}

export function getInterpretation(catalog: InterpretationCatalog, methodId: ReadingMethodId | string, value: number): InterpretationEntry | null {
  return catalog.entries.get(interpretationKey(methodId, value)) ?? null;
}

/**
 * Fingerprint of the descriptive body (themes, strengths, challenges). Two
 * positions with the same fingerprint share one meaning and are shown once.
 */
export function meaningFingerprint(e: InterpretationEntry): string {
  return JSON.stringify([e.tradition, e.themes, e.strengths, e.challenges]);
}
