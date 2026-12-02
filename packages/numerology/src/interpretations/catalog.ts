/**
 * AURA-NUM-03-I2 -- deterministic, versioned interpretation lookup.
 *
 * A catalog is built once from a list of entries. In production mode every
 * entry is re-checked against the publication gates, so content that slipped
 * into a module without passing them is dropped, not shown (defence in
 * depth behind the generator). Lookup is by exact (methodId, value).
 */
import { publicationFailures, type GateFailure } from './gates';
import type { InterpretationEntry, ReadingMethodId } from './types';

export interface InterpretationCatalog {
  version: string;
  /** 'PUBLISHED' re-applies every gate; 'PREVIEW' is for synthetic fixtures outside production only. */
  mode: 'PUBLISHED' | 'PREVIEW';
  entries: ReadonlyMap<string, InterpretationEntry>;
  rejected: ReadonlyArray<{ id: string; failures: GateFailure[] }>;
}

export function interpretationKey(methodId: string, value: number): string {
  return `${methodId}:${value}`;
}

export function createInterpretationCatalog(
  entries: readonly InterpretationEntry[],
  options: { version: string; mode?: 'PUBLISHED' | 'PREVIEW'; nodeEnv?: string | undefined }
): InterpretationCatalog {
  const mode = options.mode ?? 'PUBLISHED';
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  if (mode === 'PREVIEW' && nodeEnv === 'production') {
    throw new Error('Preview interpretation catalogs are not allowed in production.');
  }
  const map = new Map<string, InterpretationEntry>();
  const rejected: { id: string; failures: GateFailure[] }[] = [];
  for (const e of entries) {
    const key = interpretationKey(e.methodId, e.value);
    if (map.has(key)) throw new Error(`Duplicate interpretation for ${key}`);
    if (mode === 'PUBLISHED') {
      const failures = publicationFailures(e);
      if (failures.length) {
        rejected.push({ id: e.id, failures });
        continue;
      }
    }
    map.set(key, e);
  }
  return { version: options.version, mode, entries: map, rejected };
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
