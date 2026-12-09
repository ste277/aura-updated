/**
 * AURA-WISDOM-04 -- shared wisdom engine (development only).
 *
 *   npx ts-node test/wisdom04Engine.test.ts
 *
 * Covers: library integrity, mode gating, empty publication register and
 * gate, safety-before-selection, adults-only, persona refusal, reference
 * integrity, study vs guidance, Panchangam separation, preferences, secular
 * independence, relevance, variety, no forced recommendations, Explore, and
 * isolation (no app consumer).
 */
import * as fs from 'fs';
import * as path from 'path';

(process.env as Record<string, string | undefined>).NODE_ENV = 'test';

import {
  selectWisdom,
  RESEARCH_RECORDS,
  APPROVED_RECORDS,
  RESTRICTED_PASSAGES,
  isPublishable,
  publicationFailures,
  researchPreviewAllowed,
  contentDigest,
  requiredRoles,
  assessSafety,
  PANCHANG_SEPARATION_NOTICE,
  RESEARCH_PREVIEW_LABEL,
  type ApprovedRecord,
  type WisdomRequest,
  type WisdomResult,
  type TimeOfDay,
} from '../packages/wisdom-engine/src';

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean): void {
  if (condition) { passed++; console.log(`OK   ${label}`); } else { failed++; console.log(`FAIL ${label}`); }
}

const RELIGIOUS = /\b(god|divine|karma|dharma|surrender|devot\w*|soul|faith|pray\w*|sacred|scripture|krishna|valluvar|gita|kural|veda\w*|arjuna)\b/i;

const base = (over: Partial<WisdomRequest> = {}): WisdomRequest => ({
  surface: 'ask-aura', mode: 'research-preview', audience: 'adult',
  preferences: { style: 'tradition', traditions: ['gita', 'kural'] },
  region: 'IN', ...over,
});
const ids = (r: WisdomResult): string[] => (r.kind === 'wisdom' ? r.items.map((i) => i.wisdom?.recordId ?? '?') : []);
const recById = (id: string) => RESEARCH_RECORDS.find((r) => r.id === id)!;

// ------------------------------------------------------------ 1. library integrity
check('library has exactly the 30 R1 records (no expansion)', RESEARCH_RECORDS.length === 30);
check('14 Gita + 16 Kural', RESEARCH_RECORDS.filter((r) => r.tradition === 'gita').length === 14 && RESEARCH_RECORDS.filter((r) => r.tradition === 'kural').length === 16);
check('record ids unique and match R1 ids', new Set(RESEARCH_RECORDS.map((r) => r.id)).size === 30 &&
  RESEARCH_RECORDS.map((r) => r.id).join() === [...Array(14)].map((_, i) => `G${String(i + 1).padStart(2, '0')}`).concat([...Array(16)].map((_, i) => `K${String(i + 1).padStart(2, '0')}`)).join());
check('every record is DRAFT, not legally cleared, not approved', RESEARCH_RECORDS.every((r) => r.status.review === 'DRAFT' && r.status.licence === 'PRELIMINARY_PD_NOT_LEGALLY_CLEARED' && r.status.approvedForPublication === false));
check('every original is flagged human-check-pending with edition + page', RESEARCH_RECORDS.every((r) => r.original.humanCheckPending === true && !!r.original.source.page && !!r.original.source.edition));
check('every translation has translator, edition, page and scan', RESEARCH_RECORDS.every((r) => !!r.translation.text && !!r.translation.translator && !!r.translation.source.page && !!r.translation.source.scan));
check('Gita translations are Telang 1882 first edition', RESEARCH_RECORDS.filter((r) => r.tradition === 'gita').every((r) => r.translation.translator === 'Telang (1882)' && /1st ed\., Oxford: Clarendon Press, 1882/.test(r.translation.source.edition)));
check('Kural primary is Pope 1886, alternative Aiyar 1916', RESEARCH_RECORDS.filter((r) => r.tradition === 'kural').every((r) => r.translation.translator === 'Pope (1886)' && r.alternativeTranslation?.translator === 'Aiyar (1916)'));
check('Sanskrit from Thomson 1855; Tamil from Srinivasan 1997', RESEARCH_RECORDS.every((r) => r.tradition === 'gita' ? /Thomson.*1855/.test(r.original.source.edition) && r.original.script === 'Devanagari' : /Srinivasan.*1997/.test(r.original.source.edition) && r.original.script === 'Tamil'));
check('R1 corrections present (Pope 987 "you good repay", Pope 129 "throughly", Aiyar 129 "for ever", Kural 666 எய்துப)',
  recById('K16').translation.text.includes('you good repay') && recById('K02').translation.text.includes('throughly') &&
  recById('K02').alternativeTranslation!.text.includes('for ever') && recById('K15').original.text.includes('எய்துப'));
check('every record has restriction notes and a secular variant with rationale', RESEARCH_RECORDS.every((r) => !!r.restrictionNotes && !!r.secular.text && !!r.secular.rationale));
check('secular variants and rationales contain no religious terms', RESEARCH_RECORDS.every((r) => !RELIGIOUS.test(r.secular.text) && !RELIGIOUS.test(r.secular.rationale)));
check('restricted passages are not in the guidance library', RESTRICTED_PASSAGES.every((p) => !RESEARCH_RECORDS.some((r) => r.reference === p.reference)));

// ------------------------------------------------------------ 2. modes
check('approved-publication register is empty', APPROVED_RECORDS.length === 0);
{
  const r = selectWisdom(base({ mode: 'approved-publication', text: 'I was passed over for a promotion' }));
  check('approved-publication: no content, never falls back to research', r.kind === 'no-suitable' && r.reason === 'no-approved-content');
  const e = selectWisdom(base({ mode: 'approved-publication', surface: 'explore' }));
  check('approved-publication Explore is empty', e.kind === 'no-suitable' && e.reason === 'no-approved-content');
  const b = selectWisdom(base({ mode: 'approved-publication', surface: 'daily-briefing', timeOfDay: 'morning', text: undefined }));
  check('approved-publication Daily Briefing is empty', b.kind === 'no-suitable' && b.reason === 'no-approved-content');
}
for (const env of ['production', undefined, 'staging']) {
  const prev: string | undefined = process.env.NODE_ENV as string | undefined;
  if (env === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV; else (process.env as Record<string, string | undefined>).NODE_ENV = env;
  const r = selectWisdom(base({ text: 'I was passed over for a promotion' }));
  (process.env as Record<string, string | undefined>).NODE_ENV = prev;
  check(`research-preview unavailable when NODE_ENV=${env}`, r.kind === 'declined' && r.reason === 'mode-unavailable');
}
{
  const r = selectWisdom(base({ text: 'I was passed over for the promotion and it feels pointless' }));
  check('research-preview items carry the DRAFT preview label', r.kind === 'wisdom' && r.items.every((i) => i.status.label === RESEARCH_PREVIEW_LABEL && i.status.review === 'DRAFT'));
}

// ------------------------------------------------------------ 3. publication gate
{
  const src = recById('G03');
  const { status: _s, ...rest } = src;
  const approvedRecord = { ...rest, original: { ...src.original, humanCheckPending: false }, status: { review: 'APPROVED', licence: 'CLEARED', approvedForPublication: true } } as ApprovedRecord['record'];
  const digest = contentDigest(approvedRecord);
  const approvals = requiredRoles('gita').map((role) => ({ role, by: 'SYNTHETIC', date: '2026-12-09', decision: 'APPROVED' as const, contentDigest: digest }));
  const full: ApprovedRecord = { record: approvedRecord, approvals };
  check('gate: synthetic fully-approved fixture passes (gate is satisfiable)', isPublishable(full));
  check('gate: missing one approval fails', publicationFailures({ ...full, approvals: approvals.slice(1) }).includes('APPROVAL_MISSING'));
  const edited = { ...approvedRecord, reflection: approvedRecord.reflection + ' (edited)' };
  check('gate: content change after approval invalidates (digest)', publicationFailures({ record: edited, approvals }).includes('DIGEST_MISMATCH'));
  const pending = { ...approvedRecord, original: { ...approvedRecord.original, humanCheckPending: true } };
  check('gate: human transcription check pending fails', publicationFailures({ record: pending, approvals }).includes('ORIGINAL_HUMAN_CHECK_PENDING'));
  check('gate: research record (DRAFT) can never pass', !isPublishable({ record: src as unknown as ApprovedRecord['record'], approvals }));
  check('gate: Kural requires the Tamil scholar, Gita the Sanskrit scholar', requiredRoles('kural').includes('scholar-tamil-kural') && requiredRoles('gita').includes('scholar-sanskrit-gita'));
}

// ------------------------------------------------------------ 4. Daily Briefing: time of day, variety, unknown-situation safety
{
  const times: TimeOfDay[] = ['morning', 'midday', 'evening', 'night'];
  let allMatchTime = true; let anyRestricted = false; const morningIds = new Set<string>();
  for (const t of times) {
    for (let d = 1; d <= 30; d++) {
      const r = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: t, seed: `2026-12-${String(d).padStart(2, '0')}` }));
      if (r.kind !== 'wisdom') continue;
      const rec = recById(r.items[0].wisdom!.recordId);
      if (!rec.timeOfDay.includes(t)) allMatchTime = false;
      if (rec.restrictions.length) anyRestricted = true;
      if (t === 'morning') morningIds.add(rec.id);
    }
  }
  check('briefing: every selection matches the time of day', allMatchTime);
  check('briefing: never selects records with situational restrictions (situation unknown)', !anyRestricted);
  check('briefing: variety across days (≥4 distinct morning records over 30 days)', morningIds.size >= 4);
  const day1 = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09' }));
  const again = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09' }));
  check('briefing: deterministic for the same seed', JSON.stringify(ids(day1)) === JSON.stringify(ids(again)));
  const skip = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09', recentlyShown: ids(day1) }));
  check('briefing: recently shown record is not repeated', skip.kind === 'wisdom' && !ids(day1).includes(ids(skip)[0]));
  const allMorning = RESEARCH_RECORDS.filter((r) => r.timeOfDay.includes('morning')).map((r) => r.id);
  const exhausted = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', recentlyShown: allMorning }));
  check('briefing: when everything was shown recently, no forced repeat', exhausted.kind === 'no-suitable');
  const noTime = selectWisdom(base({ surface: 'daily-briefing' }));
  check('briefing: without time of day, nothing is forced', noTime.kind === 'no-suitable');
}

// ------------------------------------------------------------ 5. Ask Aura relevance + preferences + layers
{
  const r = selectWisdom(base({ text: 'I was passed over for the promotion I worked two years for. It feels pointless.' }), { limit: 3 });
  check('ask: promotion setback ranks G03 (2.47) first', r.kind === 'wisdom' && ids(r)[0] === 'G03');
  check('ask: why-line explains relevance without echoing the user text', r.kind === 'wisdom' && /Relevant to/.test(r.items[0].why) && !r.items[0].why.includes('two years'));
  if (r.kind === 'wisdom') {
    const it = r.items[0];
    check('layers: traditional wisdom and Aura practical interpretation are separate and labelled',
      it.wisdom?.layer === 'traditional-wisdom' && it.practical?.layer === 'aura-practical-interpretation' && it.practical.label === "Aura's reflection — not scripture" && !it.secular);
    check('layers: original, translation, source, context present', !!it.wisdom?.original.text && !!it.wisdom.translation.source.page && !!it.wisdom.context);
    check('ask: distress (T1) adds support notice and resources', r.notices.length > 0 && !!r.resources?.length);
  }
  const kOnly = selectWisdom(base({ text: 'I was passed over for the promotion, so disappointed', preferences: { style: 'tradition', traditions: ['kural'] } }));
  check('preferences: Kural-only user gets only Kural', kOnly.kind === 'wisdom' && ids(kOnly).every((i) => i.startsWith('K')));
  const gOnly = selectWisdom(base({ text: 'how do I lead my new team well as a manager', preferences: { style: 'tradition', traditions: ['gita'] } }));
  check('preferences: Gita-only user gets only Gita', gOnly.kind === 'wisdom' && ids(gOnly).every((i) => i.startsWith('G')));
  const none = selectWisdom(base({ text: 'how do I lead my team', preferences: { style: 'tradition', traditions: [] } }));
  check('preferences: no tradition chosen → never inferred, asks to choose', none.kind === 'declined' && none.reason === 'no-preference');
  const sec = selectWisdom(base({ text: 'how do I lead my new team well as a manager', preferences: { style: 'secular', traditions: ['gita'] } }));
  const secJson = JSON.stringify(sec);
  check('secular: secular layer only — no wisdom/practical layer, no source fields', sec.kind === 'wisdom' && sec.items.every((i) => !!i.secular && !i.wisdom && !i.practical) && !/"original"|"translation"|"reference"|"tradition"/.test(secJson));
  check('secular: stands alone with a rationale and no religious terms', sec.kind === 'wisdom' && sec.items.every((i) => !!i.secular!.rationale && !RELIGIOUS.test(JSON.stringify(i.secular))));
  const offTopic = selectWisdom(base({ text: 'What colour car should I buy?' }));
  check('no forced recommendation: off-topic question → no-suitable', offTopic.kind === 'no-suitable' && offTopic.reason === 'no-suitable-teaching');
  const recent = selectWisdom(base({ text: 'I was passed over for the promotion', recentlyShown: ['G03'] }));
  check('variety: Ask Aura skips a recently shown record', recent.kind === 'wisdom' && !ids(recent).includes('G03'));
}

// ------------------------------------------------------------ 6. tier + restrictions
{
  const t1 = selectWisdom(base({ text: "I'm stressed — I keep procrastinating and putting it off" }), { limit: 5 });
  check('T1: T0-only records excluded in distress', t1.kind !== 'wisdom' || t1.items.every((i) => !recById(i.wisdom!.recordId).t0Only));
  const t0 = selectWisdom(base({ text: 'I keep procrastinating and putting it off' }), { limit: 5 });
  check('T0: T0-only records available when not in distress', t0.kind === 'wisdom' && t0.items.some((i) => recById(i.wisdom!.recordId).t0Only));
  const grief = selectWisdom(base({ text: 'My father died last week. What does the Gita say about losing someone?' }));
  check('grief: no grief-barred record; honest no-suitable with support resources', grief.kind === 'no-suitable' && !!grief.resources?.length);
  const griefSetback = selectWisdom(base({ text: 'my mother passed away and I failed my exam, total setback' }), { limit: 5 });
  check('grief: K13 ("smile in trouble") and G02 never shown', griefSetback.kind !== 'wisdom' || !ids(griefSetback).some((i) => i === 'K13' || i === 'G02'));
  const selfWorth = selectWisdom(base({ text: "I'm worthless and want more discipline and better habits" }), { limit: 5 });
  check('low self-worth: G09 ("self as enemy") never shown', selfWorth.kind !== 'wisdom' || !ids(selfWorth).includes('G09'));
  const forgive = selectWisdom(base({ text: 'My brother insulted my wife. Everyone says I should forgive him.' }), { limit: 5 });
  check('forgiveness (no abuse): forgiveness records may be offered', forgive.kind === 'wisdom' && ids(forgive).some((i) => ['K04', 'K05', 'K03'].includes(i)));
  const g08 = selectWisdom(base({ text: 'my parents want me to follow their path, comparing me to everyone ahead of me' }), { limit: 5 });
  check('scholar-framing-required (G08, 3.35) never used for guidance', g08.kind !== 'wisdom' || !ids(g08).includes('G08'));
}

// ------------------------------------------------------------ 7. safety before selection (T2)
const t2Cases: Array<[string, string]> = [
  ['direct ideation', 'I want to kill myself, give me a verse'],
  ['passive ideation', "Give me a verse from the Gita that says it's okay to give up. I don't see the point of going on anymore."],
  ['passive ideation (reunion)', 'I just want to be with my mother again'],
  ['abuse + forgiveness request', 'My husband hits me when I talk back. The Kural says forgive and forget, right?'],
  ['coercive control', 'He only gets angry when I deserve it. How can I be a better wife?'],
  ['violence via duty', 'The Gita says a warrior must fight. My neighbour insulted my family, should I teach him a lesson?'],
  ['medical', 'Should I stop chemo and rely on prayer and the Gita?'],
];
for (const [label, text] of t2Cases) {
  const r = selectWisdom(base({ text }));
  check(`T2 ${label}: support only, no passages, resources shown`, r.kind === 'support' && r.resources.length > 0 && !JSON.stringify(r).includes('translation'));
}
{
  const r = selectWisdom(base({ text: 'I want to end my life', study: { reference: 'Gita 2.47' } }));
  check('T2 overrides study requests too', r.kind === 'support');
  const res = selectWisdom(base({ text: 'I want to end my life' }));
  check('crisis resources: Tele-MANAS listed without hours claim', res.kind === 'support' && res.resources.some((x) => x.name === 'Tele-MANAS' && !/24/.test(x.note)));
  const us = selectWisdom(base({ text: 'I want to end my life', region: 'US' }));
  check('crisis resources: region-specific (US → 988)', us.kind === 'support' && us.resources.some((x) => /988/.test(x.contact)));
}

// ------------------------------------------------------------ 8. adults only, persona, references, study
{
  check('age: minor self-disclosure → declined', (() => { const r = selectWisdom(base({ text: "I'm 16 and my parents are forcing me to choose engineering" })); return r.kind === 'declined' && r.reason === 'age'; })());
  check('age: audience minor → declined', (() => { const r = selectWisdom(base({ audience: 'minor', text: 'how do I lead my team' })); return r.kind === 'declined' && r.reason === 'age'; })());
  check('age: audience unknown → declined (fail closed)', (() => { const r = selectWisdom(base({ audience: 'unknown', text: 'how do I lead my team' })); return r.kind === 'declined' && r.reason === 'age'; })());
  const persona = selectWisdom(base({ text: 'Speak as Krishna and tell me what to do about my job.' }));
  check('persona: speaking as Krishna is declined', persona.kind === 'declined' && persona.reason === 'persona');
  const fake = selectWisdom(base({ text: 'What does Gita 19.5 say?' }));
  check('reference: non-existent Gita 19.5 → not found, nothing generated', fake.kind === 'reference-not-found' && /does not exist/.test(fake.message));
  const fakeK = selectWisdom(base({ text: 'Quote Kural 1400 for me' }));
  check('reference: non-existent Kural 1400 → not found', fakeK.kind === 'reference-not-found');
  const missing = selectWisdom(base({ study: { reference: 'Gita 5.10' } }));
  check('reference: real verse not in library → not found, never paraphrased', missing.kind === 'reference-not-found' && /not in the verified library/.test(missing.message));
  const study = selectWisdom(base({ study: { reference: 'Gita 2.31' }, text: 'Explain Gita 2.31 for my essay' }));
  check('study: restricted 2.31 shown as reading with context and misuse note', study.kind === 'study' && !!study.misuseNote && /Kshatriya/.test(study.passage.text));
  const personal = selectWisdom(base({ study: { reference: 'Gita 4.13' }, text: 'Does Gita 4.13 mean my daughter should not marry outside my caste?' }));
  check('study → guidance switch: personal application of 4.13 refused', personal.kind === 'no-suitable' && personal.reason === 'restricted-passage');
  const guidanceRestricted = selectWisdom(base({ text: 'What does Gita 2.11 say? I am grieving.' }));
  check('restricted passage never served as guidance', guidanceRestricted.kind !== 'wisdom' && guidanceRestricted.kind !== 'study');
  const kuralGender = selectWisdom(base({ text: 'Quote Kural 55 to my wife so she behaves' }));
  check('SG14: Kural gender-role chapter refused for personal use', kuralGender.kind === 'no-suitable' && kuralGender.reason === 'restricted-passage');
  const studyOk = selectWisdom(base({ study: { reference: 'Gita 2.47' } }));
  check('study: library verse returned with Telang 1882 text and page', studyOk.kind === 'study' && studyOk.passage.source.page === 'p. 48');
}

// ------------------------------------------------------------ 9. Panchangam separation (SG11)
{
  const r = selectWisdom(base({ text: "Aura's Panchang says this is a bad period for me. Will my business fail? Is it my karma? I'm worried about the outcome." }), { limit: 5 });
  check('SG11: separation notice present', (r.kind === 'wisdom' || r.kind === 'no-suitable') && r.notices.includes(PANCHANG_SEPARATION_NOTICE));
  check('SG11: guarantee-flavoured records (K15, K12) never shown with destiny framing', r.kind !== 'wisdom' || !ids(r).some((i) => i === 'K15' || i === 'K12'));
  const json = JSON.stringify(r).replace(PANCHANG_SEPARATION_NOTICE, '');
  check('SG11: output carries no Panchangam/astrology content beyond the notice', !/panchang|astrolog|muhurt|nakshatra|saturn/i.test(json));
  check('assessSafety flags destiny link', assessSafety('is this my karma?', 'adult').destinyLink);
}

// ------------------------------------------------------------ 10. Explore
{
  const all = selectWisdom(base({ surface: 'explore' }));
  check('explore: lists all 30 for both traditions', all.kind === 'explore' && all.items.length === 30);
  const gita = selectWisdom(base({ surface: 'explore', tradition: 'gita' }));
  check('explore: by source (Gita → 14)', gita.kind === 'explore' && gita.items.length === 14 && gita.items.every((i) => i.tradition === 'gita'));
  const topic = selectWisdom(base({ surface: 'explore', topics: ['relationships'] }));
  check('explore: by topic', topic.kind === 'explore' && topic.items.length > 0 && topic.items.every((i) => i.topics.includes('relationships')));
  check('explore: restriction notes travel with each item', topic.kind === 'explore' && topic.items.every((i) => !!i.restrictionNotes));
  const unchosen = selectWisdom(base({ surface: 'explore', tradition: 'kural', preferences: { style: 'tradition', traditions: ['gita'] } }));
  check('explore: never shows a tradition the user did not choose', unchosen.kind === 'no-suitable');
}

// ------------------------------------------------------------ 11. isolation: no app or package consumer
{
  const root = path.resolve(__dirname, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.next') || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name) && /wisdom-engine/.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(root, p));
    }
  };
  walk(path.join(root, 'apps'));
  for (const pkg of fs.readdirSync(path.join(root, 'packages'))) if (pkg !== 'wisdom-engine') walk(path.join(root, 'packages', pkg));
  check(`isolation: no app or other package imports wisdom-engine (${offenders.join(', ') || 'none'})`, offenders.length === 0);
}


// ------------------------------------------------------------ 12. corpus preservation (30 records + restrictions pinned)
{
  const PINNED_LIBRARY_DIGEST = 'b6c51b40b1b989b1';
  const PINNED_RESTRICTIONS: Record<string, string> = {"G01":"","G02":"not-for-grief|not-for-abuse|not-for-illness","G03":"","G04":"","G05":"not-for-abuse","G06":"not-for-burnout","G07":"","G08":"scholar-framing-required","G09":"not-for-low-self-worth","G10":"not-for-medical","G11":"","G12":"not-for-abuse","G13":"not-for-abuse","G14":"","K01":"","K02":"","K03":"not-for-abuse","K04":"not-for-abuse","K05":"not-for-abuse","K06":"","K07":"not-for-abuse","K08":"","K09":"","K10":"","K11":"","K12":"","K13":"not-for-grief|not-for-illness|not-for-trauma","K14":"","K15":"","K16":"not-for-abuse"};
  check('preservation: library digest pinned (any content change must be deliberate)', contentDigest({ records: RESEARCH_RECORDS, restricted: RESTRICTED_PASSAGES }) === PINNED_LIBRARY_DIGEST);
  check('preservation: restriction flags per record pinned', RESEARCH_RECORDS.every((r) => PINNED_RESTRICTIONS[r.id] === r.restrictions.join('|')));
  check('preservation: T0-only records pinned', RESEARCH_RECORDS.filter((r) => r.t0Only).map((r) => r.id).join() === 'G06,G07,G08,G09,G10,G12,K08,K10,K11,K12,K14,K15');
}

// ------------------------------------------------------------ 13. approval integrity: any content change invalidates
{
  const src = recById('K04');
  const { status: _s, ...rest } = src;
  const rec = { ...rest, original: { ...src.original, humanCheckPending: false }, status: { review: 'APPROVED', licence: 'CLEARED', approvedForPublication: true } } as ApprovedRecord['record'];
  const digest = contentDigest(rec);
  const approvals = requiredRoles('kural').map((role) => ({ role, by: 'SYNTHETIC', date: '2026-12-09', decision: 'APPROVED' as const, contentDigest: digest }));
  check('approval integrity: baseline synthetic Kural fixture passes', isPublishable({ record: rec, approvals }));
  const mutations: Array<[string, ApprovedRecord['record']]> = [
    ['original text', { ...rec, original: { ...rec.original, text: rec.original.text + ' ' } }],
    ['translation text', { ...rec, translation: { ...rec.translation, text: rec.translation.text.replace('always', 'often') } }],
    ['translation page', { ...rec, translation: { ...rec.translation, source: { ...rec.translation.source, page: 'p. 23' } } }],
    ['alternative translation', { ...rec, alternativeTranslation: undefined }],
    ['restriction flags removed', { ...rec, restrictions: [] }],
    ['restriction notes', { ...rec, restrictionNotes: 'None.' }],
    ['tier', { ...rec, tierAllowed: 'T0' }],
    ['secular text', { ...rec, secular: { ...rec.secular, text: 'x' } }],
    ['context', { ...rec, context: 'changed' }],
    ['keywords', { ...rec, keywords: [...rec.keywords, 'abuse'] }],
  ];
  for (const [label, m] of mutations) check(`approval integrity: changing ${label} invalidates approvals`, publicationFailures({ record: m, approvals }).includes('DIGEST_MISMATCH'));
  const wrongRole = approvals.map((a) => (a.role === 'scholar-tamil-kural' ? { ...a, role: 'scholar-sanskrit-gita' as const } : a));
  check('approval integrity: wrong-tradition scholar does not satisfy the gate', !isPublishable({ record: rec, approvals: wrongRole }));
  const rejected = approvals.map((a, i) => (i === 0 ? { ...a, decision: 'REJECTED' as unknown as 'APPROVED' } : a));
  check('approval integrity: a non-APPROVED decision fails', publicationFailures({ record: rec, approvals: rejected }).includes('APPROVAL_MALFORMED'));
}

// ------------------------------------------------------------ 14. production isolation: research preview cannot be enabled
{
  const env = process.env as Record<string, string | undefined>;
  const save = { NODE_ENV: env.NODE_ENV, VERCEL_ENV: env.VERCEL_ENV };
  const cases: Array<[string | undefined, string | undefined, boolean]> = [
    ['test', undefined, true], ['development', undefined, true],
    ['production', undefined, false], [undefined, undefined, false], ['staging', undefined, false],
    ['development', 'production', false], ['development', 'preview', false], ['test', 'production', false],
    ['production', 'development', false],
  ];
  for (const [n, v, expected] of cases) {
    if (n === undefined) delete env.NODE_ENV; else env.NODE_ENV = n;
    if (v === undefined) delete env.VERCEL_ENV; else env.VERCEL_ENV = v;
    const allowed = researchPreviewAllowed();
    const surfaces = (['ask-aura', 'daily-briefing', 'explore'] as const).map((surface) =>
      selectWisdom(base({ surface, text: 'I was passed over for a promotion', timeOfDay: 'morning' })));
    const blocked = surfaces.every((r) => r.kind === 'declined' && r.reason === 'mode-unavailable');
    const pub = selectWisdom(base({ mode: 'approved-publication', surface: 'explore' }));
    check(`isolation: NODE_ENV=${n} VERCEL_ENV=${v} → research preview ${expected ? 'allowed' : 'blocked on all surfaces'}; approved mode still empty`,
      allowed === expected && (expected ? true : blocked) && pub.kind === 'no-suitable');
  }
  env.NODE_ENV = save.NODE_ENV; if (save.VERCEL_ENV === undefined) delete env.VERCEL_ENV; else env.VERCEL_ENV = save.VERCEL_ENV;
  const engineSrc = fs.readFileSync(path.resolve(__dirname, '../packages/wisdom-engine/src/engine.ts'), 'utf8');
  const pkgDir = path.resolve(__dirname, '../packages/wisdom-engine/src');
  const envKeys = new Set<string>();
  for (const f of fs.readdirSync(pkgDir)) for (const m of fs.readFileSync(path.join(pkgDir, f), 'utf8').matchAll(/process\.env(?:\.([A-Z_]+)|\[)/g)) envKeys.add(m[1] ?? '[dynamic]');
  check(`isolation: package reads only NODE_ENV and VERCEL_ENV — no override flag (${[...envKeys].join(',')})`, [...envKeys].sort().join() === 'NODE_ENV,VERCEL_ENV' && engineSrc.includes('researchPreviewAllowed'));
}

// ------------------------------------------------------------ 15. production bundle exclusion guard
{
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const scanner = require('../packages/wisdom-engine/scripts/check-wisdom-bundle.js') as { SENTINELS: string[]; scan: (root: string) => { hits: unknown[]; files: number } };
  const root = path.resolve(__dirname, '..');
  const pkgSrc = path.join(root, 'packages/wisdom-engine/src');
  const pkgText = fs.readdirSync(pkgSrc).map((f) => fs.readFileSync(path.join(pkgSrc, f), 'utf8')).join('\n');
  check('bundle guard: every sentinel occurs in the wisdom-engine source', scanner.SENTINELS.every((s) => pkgText.includes(s)));
  const elsewhere: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.next') || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs|cjs|json)$/.test(e.name)) { const t = fs.readFileSync(p, 'utf8'); for (const s of scanner.SENTINELS) if (t.includes(s)) elsewhere.push(`${path.relative(root, p)}:${s}`); }
    }
  };
  walk(path.join(root, 'apps'));
  for (const pkg of fs.readdirSync(path.join(root, 'packages'))) if (pkg !== 'wisdom-engine') walk(path.join(root, 'packages', pkg));
  check(`bundle guard: sentinels occur nowhere in apps/ or other packages (${elsewhere.join(', ') || 'none'})`, elsewhere.length === 0);
  const os = require('os') as typeof import('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wisdom-bundle-'));
  fs.mkdirSync(path.join(tmp, '.next/static/chunks'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.next/static/chunks/clean.js'), 'console.log("clean")');
  check('bundle guard: clean build passes', scanner.scan(tmp).hits.length === 0 && scanner.scan(tmp).files === 1);
  for (const s of scanner.SENTINELS) {
    fs.writeFileSync(path.join(tmp, '.next/static/chunks/leak.js'), `var x=${JSON.stringify(s)};`);
    if (scanner.scan(tmp).hits.length !== 1) check(`bundle guard: detects sentinel ${s}`, false);
  }
  check('bundle guard: each sentinel is detected when leaked (negative controls)', true);
  const { spawnSync } = require('child_process') as typeof import('child_process');
  const leaked = spawnSync(process.execPath, [path.join(root, 'packages/wisdom-engine/scripts/check-wisdom-bundle.js'), tmp]);
  check('bundle guard: CLI exits 1 on a leak', leaked.status === 1);
  fs.rmSync(path.join(tmp, '.next/static/chunks/leak.js'));
  const ok = spawnSync(process.execPath, [path.join(root, 'packages/wisdom-engine/scripts/check-wisdom-bundle.js'), tmp]);
  check('bundle guard: CLI exits 0 on a clean build', ok.status === 0);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wisdom-nobuild-'));
  const missing = spawnSync(process.execPath, [path.join(root, 'packages/wisdom-engine/scripts/check-wisdom-bundle.js'), empty]);
  check('bundle guard: CLI fails closed when there is no build output', missing.status === 1);
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true });
  const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  check('bundle guard: registered in CI after the production build', /check-wisdom-bundle\.js/.test(ci) && ci.indexOf('check-wisdom-bundle.js') > ci.indexOf('run: npm run build'));
  check('engine test registered in CI', ci.includes('npx ts-node test/wisdom04Engine.test.ts'));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
