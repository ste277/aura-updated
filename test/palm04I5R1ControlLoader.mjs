// AURA-PALM-D6-I1-R3 -- ESM load hook for the in-memory negative controls (test tooling only). Registered by
// test/palm04I5R1ControlPreload.cjs; serves the mutated source of an ES module named by the active control (the G6
// guard test), so node:test runs the mutated guard without any file being written.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
globalThis.__palmControlLoaderRegistered = true; // the loader thread must not register itself again
const { mutated } = require('./palm04I5R1ControlPreload.cjs');

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:')) {
    const source = mutated.get(fileURLToPath(url));
    if (source !== undefined) return { format: 'module', source, shortCircuit: true };
  }
  return nextLoad(url, context);
}
