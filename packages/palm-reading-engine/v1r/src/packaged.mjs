// AURA-PALM-V1R-I1 -- the pinned library: catalogue, approval register and development parameters, loaded once from
// exact text constants (no file system, no node:crypto), checked against pinned SHA-256 digests, parsed and validated.
// There is NO injection path: the reading entry point binds only this pinned state.
//
// Fail closed: a digest mismatch or a validation failure in the catalogue or parameters makes the library unusable
// (research-preview refuses; publication emits nothing). A register failure makes every record ineligible for
// publication (eligibility.mjs); research-preview never reads the register.
import { CATALOGUE_TEXT, REGISTER_TEXT, PARAMETERS_TEXT } from '../library/packaged-content.mjs';
import { sha256Text } from './sha256.mjs';
import { parseSnapshot } from './canonical.mjs';
import { validateCatalogue, validateParameters } from './library.mjs';

export const PINNED_DIGESTS = Object.freeze({
  catalogue: 'a750279a3a0157f546c9f17814608fbd139acb472a51d1fcd952ddc4162e8742',
  register: '18fd6729d5d4e26d1970f6f6b528ca1a4f7edd84fe81acf9b5acff1f55bb7422',
  parameters: 'ef18af37a44d0c9ddc09942db86959655cd69bcf865bf201e003b224a0990059',
});

/**
 * Load a library from texts and digests. Never throws: returns { ok, library, parameters, register, problems } where
 * `register` is the raw register snapshot (or null) and `registerProblem` explains a register failure.
 */
export function loadPinned(texts, digests) {
  const problems = [];
  let library = null, parameters = null, register = null, registerProblem = null;
  const check = (name) => sha256Text(texts[name]) === digests[name];
  try {
    if (!check('catalogue')) throw new Error('catalogue bytes do not match the pinned digest');
    library = validateCatalogue(parseSnapshot(texts.catalogue, 'invalid-library', 'catalogue'));
  } catch (e) { problems.push(`catalogue: ${String(e?.message ?? e)}`); library = null; }
  try {
    if (!check('parameters')) throw new Error('parameter bytes do not match the pinned digest');
    parameters = validateParameters(parseSnapshot(texts.parameters, 'invalid-library', 'parameters'));
  } catch (e) { problems.push(`parameters: ${String(e?.message ?? e)}`); parameters = null; }
  try {
    if (!check('register')) throw new Error('register bytes do not match the pinned digest');
    register = parseSnapshot(texts.register, 'invalid-register', 'register');
  } catch (e) { registerProblem = String(e?.message ?? e); register = null; }
  return Object.freeze({ ok: problems.length === 0, library, parameters, register, registerProblem, problems: Object.freeze(problems) });
}

/** The shipped, pinned state (computed once at module load). */
export const pinned = loadPinned({ catalogue: CATALOGUE_TEXT, register: REGISTER_TEXT, parameters: PARAMETERS_TEXT }, PINNED_DIGESTS);
