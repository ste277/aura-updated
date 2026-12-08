// AURA-PALM-V1R-I1 -- composition and output validation (plan 50381 §4).
//
// One record at most per feature (each descriptor category maps to one record). Items carry full traceability:
// feature -> descriptor category -> record -> sources, plus the algorithm version, the parameter digest and, in
// publication mode, the approval. Research-preview items are marked unapproved and unvalidated. Not-assessed entries
// cover only the four V1R features (never marks, the upward line or internal keys). No numeric value is emitted.
import { FEATURES, FEATURE_ORDER, NOT_ASSESSED, READING_FRAME, SECTION_ORDER, V1R_ENGINE, V1RError } from './identity.mjs';

/** Compose a reading. `eligible` is a Map(id -> approval) in publication mode, null in research-preview. */
export function composeReading({ observations, library, parameters, mode, eligible }) {
  const bySlot = new Map();
  for (const { record, contentDigest } of library.records.values()) bySlot.set(`${record.requires.descriptor}/${record.requires.category}`, { record, contentDigest });
  const sections = Object.create(null);
  const notAssessed = [];
  let matchedButNotApproved = 0;
  for (const feature of FEATURE_ORDER) {
    const o = observations[feature];
    if (o === undefined) throw new V1RError('internal', `no observation for ${feature}`);
    if (Object.prototype.hasOwnProperty.call(o, 'notAssessed')) {
      if (!Object.prototype.hasOwnProperty.call(NOT_ASSESSED, o.notAssessed)) throw new V1RError('internal', `unknown not-assessed code ${o.notAssessed}`);
      notAssessed.push(Object.freeze({ feature, label: FEATURES[feature].label, code: o.notAssessed, wording: NOT_ASSESSED[o.notAssessed] }));
      continue;
    }
    const hit = bySlot.get(`${feature}/${o.category}`);
    if (!hit) { notAssessed.push(Object.freeze({ feature, label: FEATURES[feature].label, code: 'no-supported-content', wording: NOT_ASSESSED['no-supported-content'] })); continue; }
    const { record, contentDigest } = hit;
    let approval = null;
    if (mode === 'publication') {
      approval = eligible.get(record.id) ?? null;
      if (!approval) { matchedButNotApproved++; continue; } // never a research fallback
    }
    const item = Object.freeze({
      recordId: record.id,
      section: record.section,
      observation: record.observation.text,
      tradition: Object.freeze({ label: record.tradition.label, text: record.tradition.text, editorial: record.tradition.editorial }),
      reflection: record.reflection,
      sources: Object.freeze(record.sources.map((s) => Object.freeze({ author: library.sources[s.sourceId].author, title: library.sources[s.sourceId].title, locator: s.locator }))),
      attribution: record.attribution.required ? record.attribution.text : null,
      provenance: Object.freeze({
        feature,
        featureLabel: FEATURES[feature].label,
        category: o.category,
        featureProvenance: o.provenance,
        observationSource: record.observation.source,
        algorithmVersion: V1R_ENGINE.algorithmVersion,
        parameterDigest: parameters.digests[feature],
        contentDigest,
      }),
      contentStatus: mode === 'publication' ? 'APPROVED' : 'UNAPPROVED_RESEARCH_CONTENT',
      parametersValidated: mode === 'publication',
      conditionsOpen: mode === 'publication' ? Object.freeze([]) : Object.freeze([...record.conditions]),
      approval: approval ? Object.freeze({ decisionRef: approval.decisionRef, calibrationRef: approval.calibrationRef }) : null,
    });
    (sections[record.section] ??= []).push(item);
  }
  const orderedSections = SECTION_ORDER.filter((s) => sections[s]).map((s) => Object.freeze({ id: s, title: library.sections[s], items: Object.freeze(sections[s]) }));
  const itemCount = orderedSections.reduce((n, s) => n + s.items.length, 0);
  const emptyResult = itemCount > 0 ? null : mode === 'publication' && matchedButNotApproved > 0 ? 'content-not-yet-approved' : 'no-supported-content';
  return Object.freeze({
    engine: Object.freeze({ id: V1R_ENGINE.id, version: V1R_ENGINE.version, algorithmVersion: V1R_ENGINE.algorithmVersion, catalogueVersion: library.version, parametersVersion: parameters.version }),
    mode,
    contentStatus: mode === 'publication' ? 'APPROVED_ONLY' : 'UNAPPROVED_RESEARCH_CONTENT',
    // true only when the reading actually contains items, and every one is approved with approved parameters
    publicationApproved: mode === 'publication' && itemCount > 0,
    parametersValidated: mode === 'publication' && itemCount > 0,
    tierCeiling: 'tentative',
    frame: READING_FRAME,
    sections: Object.freeze(orderedSections),
    notAssessed: Object.freeze(notAssessed),
    emptyResult,
  });
}

// ---- output validation (every reading passes through it before it is returned)
const READING_KEYS = ['engine', 'mode', 'contentStatus', 'publicationApproved', 'parametersValidated', 'tierCeiling', 'frame', 'sections', 'notAssessed', 'emptyResult'];
const ITEM_KEYS = ['recordId', 'section', 'observation', 'tradition', 'reflection', 'sources', 'attribution', 'provenance', 'contentStatus', 'parametersValidated', 'conditionsOpen', 'approval'];
/** Forecast, certainty, medical and score vocabulary that must never appear in user-facing text. */
export const BANNED = /\b(will (?:be|become|have|find|meet|marry|die|live|succeed|fail)|destin(?:y|ed)|fated?|predict(?:s|ed|ion|ions)?|forecast|guarantee[sd]?|certainly|proven|scientific(?:ally)? (?:valid|proven|shown)|accura(?:te|cy)|confidence|probabilit(?:y|ies)|likelihood|score|percent|diagnos[ie]s|disease|illness|lifespan|longevity|death|wealth|marriage)\b|%/i;
/** Internal keys and measurement terms that must never reach user-facing text. */
export const INTERNAL = /\b(?:middleToPalmRatio|indexToRingRatio|palmPoints|landmarks?|gTouch|gSep|gWide|rJoin|insideMin|nearEdge|notAssessed|head-life-origin|finger-proportion|heart-ending|head-slope|joined-run|between-index-middle|UNVALIDATED|threshold|placeholder)\b|\d+\.\d+/;

function userStrings(reading) {
  const out = [];
  for (const s of reading.sections) { out.push(s.title); for (const it of s.items) out.push(it.observation, it.tradition.label, it.tradition.text, it.reflection, ...(it.attribution ? [it.attribution] : [])); }
  for (const n of reading.notAssessed) out.push(n.label, n.wording);
  return out;
}

/** Throws V1RError('invalid-output') unless the reading meets the output contract. */
export function validateReading(reading, { mode, eligible }) {
  const fail = (m) => { throw new V1RError('invalid-output', m); };
  const keys = (o, k, w) => { const got = Object.keys(o).sort().join(), want = [...k].sort().join(); if (got !== want) fail(`${w}: keys ${got}`); };
  keys(reading, READING_KEYS, 'reading');
  if (reading.mode !== mode || reading.tierCeiling !== 'tentative') fail('mode / tier');
  // the fixed frame is checked by identity (it states, in the negative, what the reading is not)
  if (reading.frame !== READING_FRAME) fail('frame');
  if (mode === 'research-preview' && (reading.publicationApproved !== false || reading.parametersValidated !== false || reading.contentStatus !== 'UNAPPROVED_RESEARCH_CONTENT')) fail('research-preview must be marked unapproved and unvalidated');
  const hasItems = reading.sections.length > 0;
  if (mode === 'publication' && (reading.contentStatus !== 'APPROVED_ONLY' || reading.publicationApproved !== hasItems || reading.parametersValidated !== hasItems)) fail('publication markings');
  if (hasItems === (reading.emptyResult !== null)) fail('emptyResult must be set exactly when there are no items');
  const seenFeatures = new Set();
  for (const s of reading.sections) {
    if (!SECTION_ORDER.includes(s.id) || s.items.length === 0) fail(`section ${s.id}`);
    for (const it of s.items) {
      keys(it, ITEM_KEYS, `item ${it.recordId}`);
      const p = it.provenance;
      if (!p || !p.feature || !p.category || !p.featureProvenance || !p.algorithmVersion || !p.parameterDigest || !p.contentDigest || it.sources.length === 0) fail(`item ${it.recordId}: provenance`);
      if (seenFeatures.has(p.feature)) fail(`two items for ${p.feature}`);
      seenFeatures.add(p.feature);
      if (it.section !== s.id) fail(`item ${it.recordId}: section`);
      if (it.tradition.editorial !== it.tradition.text.includes('[EDITORIAL]')) fail(`item ${it.recordId}: editorial flag`);
      if (mode === 'publication') {
        const a = eligible.get(it.recordId);
        if (!a || !it.approval || it.approval.decisionRef !== a.decisionRef || p.contentDigest !== a.contentDigest || it.contentStatus !== 'APPROVED') fail(`item ${it.recordId}: published without a matching approval`);
      } else if (it.contentStatus !== 'UNAPPROVED_RESEARCH_CONTENT' || it.parametersValidated !== false || it.approval !== null) fail(`item ${it.recordId}: research markings`);
    }
  }
  for (const n of reading.notAssessed) {
    if (!FEATURE_ORDER.includes(n.feature) || NOT_ASSESSED[n.code] !== n.wording) fail(`not-assessed ${n.feature}`);
    if (seenFeatures.has(n.feature)) fail(`${n.feature} both read and not assessed`);
  }
  for (const t of userStrings(reading)) {
    if (typeof t !== 'string' || !t.trim()) fail('empty user-facing string');
    if (BANNED.test(t)) fail(`banned vocabulary in: ${t.slice(0, 80)}`);
    if (INTERNAL.test(t)) fail(`internal key or number in: ${t.slice(0, 80)}`);
  }
  return reading;
}
