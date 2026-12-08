// AURA-PALM-V1R-I1 -- strict validation of the research catalogue and the development parameters.
// Every check fails closed (V1RError). Validation runs on snapshots, so nothing inherited or computed is ever read.
import { CATEGORIES, SECTION_ORDER, V1RError } from './identity.mjs';
import { digestOf, exactKeys, own } from './canonical.mjs';

const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;
const strArray = (a) => Array.isArray(a) && a.every(nonEmpty);
const LIB = 'invalid-library';
const fail = (msg) => { throw new V1RError(LIB, msg); };

const RECORD_KEYS = ['id', 'status', 'researchOnly', 'section', 'requires', 'observation', 'tradition', 'reflection', 'sources', 'attribution', 'reviewItems', 'conditions', 'research'];
const CATALOGUE_KEYS = ['catalogueVersion', 'status', 'derivedFrom', 'excludedEntries', 'thresholdPolicy', 'sections', 'sources', 'records'];

/** Validate the catalogue snapshot. Returns { version, sections, sources, records: Map(id -> { record, contentDigest }) }. */
export function validateCatalogue(cat) {
  exactKeys(cat, CATALOGUE_KEYS, 'catalogue', LIB);
  if (cat.status !== 'UNAPPROVED_RESEARCH_CONTENT') fail('catalogue: status must be UNAPPROVED_RESEARCH_CONTENT');
  if (!nonEmpty(cat.catalogueVersion)) fail('catalogue: catalogueVersion');
  exactKeys(cat.sections, SECTION_ORDER, 'catalogue.sections', LIB);
  for (const s of SECTION_ORDER) if (!nonEmpty(cat.sections[s])) fail(`catalogue.sections.${s}`);
  if (!Array.isArray(cat.excludedEntries) || !cat.excludedEntries.every((x) => own(x, 'id') && nonEmpty(x.id))) fail('catalogue.excludedEntries');
  const excluded = new Set(cat.excludedEntries.map((x) => x.id));
  if (!Array.isArray(cat.records) || cat.records.length === 0) fail('catalogue.records');
  const records = new Map();
  const claimed = new Set();
  for (const [i, r] of cat.records.entries()) {
    const where = `catalogue.records[${i}]`;
    exactKeys(r, RECORD_KEYS, where, LIB);
    if (!/^V1R-WE-[A-Z]+(-[A-Z]+)*$/.test(r.id)) fail(`${where}: id ${r.id} (V1R public-domain Western records only)`);
    if (records.has(r.id)) fail(`${where}: duplicate id ${r.id}`);
    if (excluded.has(r.id)) fail(`${where}: ${r.id} is an excluded (deferred) entry`);
    if (r.status !== 'UNAPPROVED_RESEARCH_CONTENT') fail(`${where}: status`);
    if (r.researchOnly !== false && r.researchOnly !== true) fail(`${where}: researchOnly`);
    if (!SECTION_ORDER.includes(r.section)) fail(`${where}: section ${r.section}`);
    exactKeys(r.requires, ['descriptor', 'category'], `${where}.requires`, LIB);
    if (!own(CATEGORIES, r.requires.descriptor) || !CATEGORIES[r.requires.descriptor].includes(r.requires.category)) fail(`${where}: requires ${r.requires.descriptor}/${r.requires.category}`);
    // incompatible records for one observation cannot both qualify: one record per descriptor category
    const slot = `${r.requires.descriptor}/${r.requires.category}`;
    if (claimed.has(slot)) fail(`${where}: a second record for ${slot}`);
    claimed.add(slot);
    exactKeys(r.observation, ['text', 'source'], `${where}.observation`, LIB);
    if (!nonEmpty(r.observation.text) || !['your-tracing', 'your-photo'].includes(r.observation.source)) fail(`${where}.observation`);
    exactKeys(r.tradition, ['label', 'text', 'editorial'], `${where}.tradition`, LIB);
    if (!nonEmpty(r.tradition.label) || !nonEmpty(r.tradition.text) || typeof r.tradition.editorial !== 'boolean') fail(`${where}.tradition`);
    if (r.tradition.editorial !== r.tradition.text.includes('[EDITORIAL]')) fail(`${where}.tradition.editorial must flag [EDITORIAL] text`);
    if (!nonEmpty(r.reflection) || !r.reflection.trim().endsWith('?')) fail(`${where}: reflection must be a question`);
    if (!Array.isArray(r.sources) || r.sources.length === 0) fail(`${where}: sources`);
    for (const [j, s] of r.sources.entries()) {
      exactKeys(s, ['sourceId', 'locator', 'historicalClaim', 'use', 'verification'], `${where}.sources[${j}]`, LIB);
      if (!own(cat.sources, s.sourceId) || !nonEmpty(s.locator)) fail(`${where}.sources[${j}]: unknown source or empty locator`);
    }
    exactKeys(r.attribution, ['required', 'text'], `${where}.attribution`, LIB);
    if (typeof r.attribution.required !== 'boolean' || (r.attribution.required && !nonEmpty(r.attribution.text)) || (!r.attribution.required && r.attribution.text !== null)) fail(`${where}.attribution`);
    if (!strArray(r.reviewItems) || r.reviewItems.length === 0 || !strArray(r.conditions)) fail(`${where}: reviewItems / conditions`);
    if (r.research === null || typeof r.research !== 'object') fail(`${where}: research`);
    // review 446 P3: the approved content is everything a published item shows -- the record, its section title and
    // the catalogue entries of the sources it cites -- so editing any of them revokes the record's approval
    const shown = { record: r, sectionTitle: cat.sections[r.section], sources: r.sources.map((x) => ({ sourceId: x.sourceId, entry: cat.sources[x.sourceId] })) };
    records.set(r.id, Object.freeze({ record: r, contentDigest: digestOf(shown) }));
  }
  for (const [k, s] of Object.entries(cat.sources)) if (!nonEmpty(s.author) || !nonEmpty(s.title)) fail(`catalogue.sources.${k}`);
  return Object.freeze({ version: cat.catalogueVersion, sections: cat.sections, sources: cat.sources, records });
}

const UNVALIDATED = 'UNVALIDATED_DEV_ONLY';
const PARAM_KEYS = Object.freeze({
  'head-slope': ['status', 'straightMax', 'slopingMin', 'margin', 'blockingQualityIssues', 'provenance'],
  'head-life-origin': ['status', 'gTouch', 'gSep', 'margin', 'tol', 'rJoin', 'gWide', 'insideMin', 'resampleStep', 'blockingQualityIssues', 'provenance'],
  'finger-proportion': ['status', 'shortMax', 'longMin', 'margin', 'requiredMeasurementStatus', 'provenance'],
  'heart-ending': ['status', 'margin', 'blockingQualityIssues', 'provenance'],
});
const onGrid = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 10 && Math.round(v * 10000) / 10000 === v;

/** Validate the development parameters. Returns { version, descriptors, digests: { descriptor -> digest } }. */
export function validateParameters(p) {
  exactKeys(p, ['parametersVersion', 'status', 'note', 'descriptors'], 'parameters', LIB);
  if (p.status !== UNVALIDATED || !nonEmpty(p.parametersVersion)) fail('parameters: status must be UNVALIDATED_DEV_ONLY');
  exactKeys(p.descriptors, Object.keys(PARAM_KEYS), 'parameters.descriptors', LIB);
  const digests = Object.create(null);
  for (const [d, keys] of Object.entries(PARAM_KEYS)) {
    const b = p.descriptors[d];
    exactKeys(b, keys, `parameters.descriptors.${d}`, LIB);
    if (b.status !== UNVALIDATED) fail(`parameters.descriptors.${d}: every parameter block is UNVALIDATED_DEV_ONLY`);
    for (const k of keys) if (!['status', 'provenance', 'blockingQualityIssues', 'requiredMeasurementStatus'].includes(k) && !onGrid(b[k])) fail(`parameters.descriptors.${d}.${k}: must be a non-negative value on the 0.0001 grid`);
    if (own(b, 'blockingQualityIssues') && !strArray(b.blockingQualityIssues)) fail(`parameters.descriptors.${d}.blockingQualityIssues`);
    digests[d] = digestOf(b);
  }
  const hs = p.descriptors['head-slope'], fp = p.descriptors['finger-proportion'], o = p.descriptors['head-life-origin'];
  if (!(hs.straightMax < hs.slopingMin) || !(fp.shortMax < fp.longMin) || !(o.gTouch < o.gSep && o.gSep < o.gWide) || o.resampleStep <= 0) fail('parameters: band order');
  if (fp.requiredMeasurementStatus !== 'measured') fail('parameters: finger-proportion requires measured status');
  return Object.freeze({ version: p.parametersVersion, descriptors: p.descriptors, digests: Object.freeze(digests) });
}
