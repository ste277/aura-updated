/**
 * AURA-WISDOM-05 -- the app's only way to the wisdom engine, on the server. Development only: production builds get
 * ./wisdomReading.unpublished instead (wisdom-build-exclusion.js), and the engine itself refuses outside development.
 */
import { readingLibrary, type ReadingPassage } from '../../../packages/wisdom-engine/src';

export type { ReadingPassage } from '../../../packages/wisdom-engine/src';

export function readableWisdom(): ReadingPassage[] | null {
  return readingLibrary();
}
