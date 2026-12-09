// AURA-PALM-V1R-I1 -- pinned library: digests, browser-safe hashing, strict catalogue/parameter validation, fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256Hex, sha256Text } from '../src/sha256.mjs';
import { loadPinned, pinned, PINNED_DIGESTS } from '../src/packaged.mjs';
import { CATALOGUE_TEXT, REGISTER_TEXT, PARAMETERS_TEXT } from '../library/packaged-content.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const texts = () => ({ catalogue: CATALOGUE_TEXT, register: REGISTER_TEXT, parameters: PARAMETERS_TEXT });
const digestsFor = (t) => ({ catalogue: sha256Text(t.catalogue), register: sha256Text(t.register), parameters: sha256Text(t.parameters) });
/** Load an edited catalogue with digests re-pinned to the edit, so only validation decides. */
const withCatalogue = (edit) => { const t = texts(); const c = JSON.parse(t.catalogue); edit(c); t.catalogue = JSON.stringify(c); return loadPinned(t, digestsFor(t)); };
const withParams = (edit) => { const t = texts(); const p = JSON.parse(t.parameters); edit(p); t.parameters = JSON.stringify(p); return loadPinned(t, digestsFor(t)); };

test('P1 pure-JS SHA-256 equals node:crypto (empty, block edges, UTF-8, random)', () => {
  const cases = [new Uint8Array(0), new Uint8Array(55), new Uint8Array(56), new Uint8Array(64), new Uint8Array(119), new TextEncoder().encode('pitṛlekhā ¶571 — “quote”')];
  for (let i = 0; i < 40; i++) cases.push(crypto.randomBytes(i * 37));
  for (const b of cases) assert.equal(sha256Hex(new Uint8Array(b)), crypto.createHash('sha256').update(b).digest('hex'));
});

test('P2 the packaged texts are the library files byte for byte, and the pins are their digests', () => {
  execFileSync(process.execPath, [path.join(PKG, 'library/generate-packaged-content.mjs'), '--check'], { stdio: 'pipe' });
  for (const [k, f] of [['catalogue', 'research-catalogue.json'], ['register', 'approval-register.json'], ['parameters', 'dev-parameters.json']]) {
    const bytes = fs.readFileSync(path.join(PKG, 'library', f));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), PINNED_DIGESTS[k], f);
  }
});

test('P3 the shipped state loads: 9 public-domain Western records, deferred PITR absent, empty register, unvalidated parameters', () => {
  assert.equal(pinned.ok, true, pinned.problems.join('; '));
  assert.deepEqual([...pinned.library.records.keys()].sort(), ['V1R-WE-FINGER-LONG', 'V1R-WE-FINGER-SHORT', 'V1R-WE-HEAD-SLOPING', 'V1R-WE-HEAD-STRAIGHT', 'V1R-WE-HEART-BETWEEN', 'V1R-WE-HEART-JUPITER', 'V1R-WE-HEART-SATURN', 'V1R-WE-ORIGIN-JOINED', 'V1R-WE-ORIGIN-SEPARATE']);
  assert.ok(!CATALOGUE_TEXT.includes('"id": "V1R-IN-PITR-KNOWLEDGE",\n    "status"'), 'PITR is not a record');
  for (const { record } of pinned.library.records.values()) {
    assert.equal(record.status, 'UNAPPROVED_RESEARCH_CONTENT');
    assert.equal(record.attribution.required, false, 'public-domain sources only');
  }
  assert.deepEqual(pinned.library.records.get('V1R-WE-HEART-SATURN').record.conditions, ['W-2', 'C-9']);
  assert.deepEqual([pinned.register.entries.length, pinned.register.parameterApprovals.length], [0, 0]);
  for (const b of Object.values(pinned.parameters.descriptors)) assert.equal(b.status, 'UNVALIDATED_DEV_ONLY');
  assert.ok(Object.isFrozen(pinned.library.records.get('V1R-WE-HEAD-STRAIGHT').record.sources[0]));
  assert.equal(Object.getPrototypeOf(pinned.library.records.get('V1R-WE-HEAD-STRAIGHT').record), null);
});

test('P4 wording is the 50380 research wording, unchanged (spot check against the converted fields)', () => {
  const r = pinned.library.records.get('V1R-WE-HEART-JUPITER').record;
  assert.equal(r.tradition.editorial, true);
  assert.match(r.tradition.text, /^Nineteenth-century Western palmists read a heart line beginning under the index finger as idealistic, steady affection\. \[EDITORIAL\]/);
  assert.equal(JSON.parse(CATALOGUE_TEXT).derivedFrom.sha256, '291da571218cd467fdcc4d5019527b9a0a350f5d4c17d46e94701bec71a2bebd');
});

test('P5 fail closed: altered bytes in any library file (pins unchanged)', () => {
  for (const k of ['catalogue', 'parameters']) {
    const t = texts(); t[k] = t[k].replace('}', ' }');
    const s = loadPinned(t, PINNED_DIGESTS);
    assert.equal(s.ok, false, k);
    assert.equal(k === 'catalogue' ? s.library : s.parameters, null);
  }
  const t = texts(); t.register = t.register.replace('[]', '[ ]');
  const s = loadPinned(t, PINNED_DIGESTS);
  assert.equal(s.register, null);
  assert.match(s.registerProblem, /pinned digest/);
});

test('P6 fail closed: catalogue schema violations (re-pinned, so validation alone decides)', () => {
  const bad = {
    'unknown record field': (c) => { c.records[0].extra = 1; },
    'unknown top-level field': (c) => { c.extra = 1; },
    'duplicate id': (c) => { c.records[1].id = c.records[0].id; },
    'deferred PITR as a record': (c) => { c.records[0].id = 'V1R-IN-PITR-KNOWLEDGE'; },
    'non-Western id': (c) => { c.records[0].id = 'V1R-IN-OTHER'; },
    'two records for one category': (c) => { c.records[1].requires = { ...c.records[0].requires }; },
    'unknown category': (c) => { c.records[0].requires.category = 'wavy'; },
    'reflection not a question': (c) => { c.records[0].reflection = 'Think about it.'; },
    'editorial flag missing': (c) => { const r = c.records.find((x) => x.tradition.editorial); r.tradition.editorial = false; },
    'attribution required without text': (c) => { c.records[0].attribution.required = true; },
    'unknown source': (c) => { c.records[0].sources[0].sourceId = 'nowhere'; },
    'approved status inside the catalogue': (c) => { c.records[0].status = 'APPROVED'; },
    'no review items': (c) => { c.records[0].reviewItems = []; },
    '__proto__ key': (c) => { c.records[0] = JSON.parse(JSON.stringify(c.records[0]).replace('{"id"', '{"__proto__":{"x":1},"id"')); },
  };
  for (const [name, edit] of Object.entries(bad)) { const s = withCatalogue(edit); assert.equal(s.library, null, name); assert.equal(s.ok, false, name); }
});

test('P7 fail closed: parameter violations', () => {
  const bad = {
    'claims validation': (p) => { p.descriptors['head-slope'].status = 'VALIDATED'; },
    'off-grid value': (p) => { p.descriptors['head-slope'].margin = 0.00001; },
    'band order': (p) => { p.descriptors['finger-proportion'].shortMax = 0.99; },
    'missing parameter': (p) => { delete p.descriptors['head-life-origin'].rJoin; },
    'extra parameter': (p) => { p.descriptors['heart-ending'].secret = 0.1; },
    'uncertain measurements allowed': (p) => { p.descriptors['finger-proportion'].requiredMeasurementStatus = 'uncertain'; },
  };
  for (const [name, edit] of Object.entries(bad)) { const s = withParams(edit); assert.equal(s.parameters, null, name); }
});
