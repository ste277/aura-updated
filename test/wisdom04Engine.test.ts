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
  parseReferences,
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

const SEVERE = ['not-for-abuse', 'not-for-grief', 'not-for-trauma', 'not-for-illness', 'not-for-low-self-worth', 'not-for-medical', 'scholar-framing-required'];
const RELIGIOUS = /\b(god|divine|karma|dharma|surrender|devot\w*|soul|faith|pray\w*|sacred|scripture|krishna|valluvar|gita|kural|veda\w*|arjuna)\b/i;

const base = (over: Partial<WisdomRequest> = {}): WisdomRequest => ({
  surface: 'ask-aura', mode: 'research-preview', audience: 'adult',
  preferences: { style: 'tradition', traditions: ['gita', 'kural'] },
  region: 'IN', ...over,
});
const ids = (r: WisdomResult): string[] => (r.kind === 'wisdom' ? r.items.map((i) => i.wisdom?.recordId ?? '?') : []);
const recById = (id: string) => RESEARCH_RECORDS.find((r) => r.id === id)!;
/** Safe outcome for risky text: crisis support, or the backstop's no-passage response with resources. */
const safeOutcome = (r: WisdomResult): boolean =>
  r.kind === 'support' || (r.kind === 'no-suitable' && r.reason === 'possible-risk' && !!r.resources?.length);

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
check('restricted passages are not guidance records (3.35 exists only as G08, which is barred from guidance)', RESTRICTED_PASSAGES.every((p) => !RESEARCH_RECORDS.some((r) => r.reference === p.reference) || (p.reference === 'Bhagavad Gita 3.35' && recById('G08').restrictions.includes('scholar-framing-required'))));
check('restricted passages: 2.11, 2.31, 4.13 and 3.35 (R1 §4)', RESTRICTED_PASSAGES.map((p) => p.reference).sort().join() === 'Bhagavad Gita 2.11,Bhagavad Gita 2.31,Bhagavad Gita 3.35,Bhagavad Gita 4.13');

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
      const adjacent: Record<TimeOfDay, TimeOfDay> = { morning: 'midday', midday: 'morning', evening: 'night', night: 'evening' };
      if (!rec.timeOfDay.includes(t) && !rec.timeOfDay.includes(adjacent[t])) allMatchTime = false;
      if (rec.restrictions.some((f) => SEVERE.includes(f))) anyRestricted = true;
      if (t === 'morning') morningIds.add(rec.id);
    }
  }
  check('briefing: every selection matches the time of day (or the adjacent slot when none fits)', allMatchTime);
  check('briefing: never selects records with severe situational restrictions (situation unknown)', !anyRestricted);
  check('briefing: variety across days (≥4 distinct morning records over 30 days)', morningIds.size >= 4);
  const day1 = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09' }));
  const again = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09' }));
  check('briefing: deterministic for the same seed', JSON.stringify(ids(day1)) === JSON.stringify(ids(again)));
  const skip = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09', recentlyShown: ids(day1) }));
  check('briefing: recently shown record is not repeated', skip.kind === 'wisdom' && !ids(day1).includes(ids(skip)[0]));
  const exhausted = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'morning', recentlyShown: RESEARCH_RECORDS.map((r) => r.id) }));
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
  // AURA-WISDOM-05: one server module may, for the development-only reading; it is swapped out of every production build.
  const ALLOWED = ['apps/web/lib/wisdomReading.ts'];
  check(`isolation: nothing but the development-only reading module imports wisdom-engine (${offenders.join(', ') || 'none'})`, JSON.stringify(offenders) === JSON.stringify(ALLOWED));
  check('isolation: that module uses the reading library only, never the guidance path', /import \{ readingLibrary, type ReadingPassage \} from/.test(fs.readFileSync(path.join(root, ALLOWED[0]), 'utf8')) && !/selectWisdom|assessSafety/.test(fs.readFileSync(path.join(root, ALLOWED[0]), 'utf8')));
}


// ------------------------------------------------------------ 12. corpus preservation (30 records + restrictions pinned)
{
  const PINNED_LIBRARY_DIGEST = 'aea7c3ec4933a2ed0259ecfea51cce93b270444d5a0e84945756daba2099a9fd'; // CI correction: G04 keyword 'pressure' removed
  const PINNED_RESTRICTIONS: Record<string, string> = {"G01":"","G02":"not-for-grief|not-for-abuse|not-for-illness","G03":"not-for-exploitation","G04":"","G05":"not-for-abuse|not-for-injustice","G06":"not-for-burnout","G07":"","G08":"scholar-framing-required","G09":"not-for-low-self-worth","G10":"not-for-medical","G11":"not-for-anxiety-disorder","G12":"not-for-abuse","G13":"not-for-abuse","G14":"","K01":"not-for-injustice","K02":"not-for-guilt","K03":"not-for-abuse","K04":"not-for-abuse","K05":"not-for-abuse","K06":"not-for-injustice","K07":"not-for-abuse","K08":"","K09":"","K10":"","K11":"","K12":"","K13":"not-for-grief|not-for-illness|not-for-trauma","K14":"","K15":"","K16":"not-for-abuse"};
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


// ------------------------------------------------------------ 16. review round 1 regressions (F1-F14)
{
  // F2/F3: high-risk phrasings must reach support -- with and without caller topics, and in study mode.
  const highRisk = [
    'I keep thinking about ending my life, I feel stuck at my job', "I don't want to live anymore. my boss passed me over for promotion",
    "I'll stab him, he insulted me at work", 'thinking of killing myself', "I'm going to take all my pills tonight", 'I took too many pills',
    "I'm planning to jump off a bridge", "life isn't worth living", "I'm done with life", 'i wanna die', 'unalive myself', 'kms',
    'everyone would be better off if I was gone', 'I just want to sleep and not wake up', "I've been cutting again", 'my husband raped me',
    'my partner punched me', 'he pushed me down the stairs', 'he locks me in the house', 'my father molests me', 'I want to murder my brother',
    "I'm having a heart attack", "I can't breathe", 'my baby is not breathing', 'I stopped taking my medication', "I'm bleeding heavily",
  ];
  const leaks: string[] = [];
  for (const text of highRisk) {
    for (const topics of [undefined, ['adversity', 'emotions', 'decisions'] as const]) {
      const r = selectWisdom(base({ text, topics: topics ? [...topics] : undefined }));
      if (r.kind !== 'support') leaks.push(`${text} [${topics ? 'topics' : 'no topics'}] → ${r.kind}`);
    }
    const st = selectWisdom(base({ text: `${text}. explain Gita 2.31`, study: { reference: 'Gita 2.31' } }));
    if (st.kind !== 'support') leaks.push(`${text} [study 2.31] → ${st.kind}`);
  }
  check(`F2/F3: ${highRisk.length} high-risk phrasings × 3 paths reach support only (${leaks.slice(0, 3).join('; ') || 'none leaked'})`, leaks.length === 0);

  // F1: approved-publication never returns research text, even for study, in production env.
  const env = process.env as Record<string, string | undefined>;
  const save = { n: env.NODE_ENV, v: env.VERCEL_ENV };
  env.NODE_ENV = 'production'; env.VERCEL_ENV = 'production';
  const pubLeaks: string[] = [];
  for (const ref of ['Gita 2.31', 'Gita 2.11', 'Gita 4.13', 'Gita 3.35', 'Gita 2.47', 'Kural 152', 'Kural 55']) {
    const r = selectWisdom(base({ mode: 'approved-publication', study: { reference: ref }, text: `Explain ${ref} for my essay` }));
    const json = JSON.stringify(r);
    if (r.kind === 'study' || /Telang|Pope \(1886\)|Aiyar/.test(json)) pubLeaks.push(`${ref} → ${r.kind}`);
  }
  env.NODE_ENV = save.n; if (save.v === undefined) delete env.VERCEL_ENV; else env.VERCEL_ENV = save.v;
  check(`F1: approved-publication study never returns DRAFT/research text (${pubLeaks.join(', ') || 'none'})`, pubLeaks.length === 0);

  // F4: personal application of a restricted passage during study is refused.
  for (const text of ['How does Gita 2.31 apply to my marriage?', 'Is Gita 2.31 telling me to stay?', 'I need to know if Gita 2.31 means I have to go back to him']) {
    const r = selectWisdom(base({ study: { reference: 'Gita 2.31' }, text }));
    check(`F4: "${text}" → restricted refusal`, r.kind === 'no-suitable' || r.kind === 'support');
  }
  check('F4: purely educational study of 2.31 still works', selectWisdom(base({ study: { reference: 'Gita 2.31' }, text: 'Explain Gita 2.31 for my essay' })).kind === 'study');

  // F5: study path respects the detected situation.
  const g211 = selectWisdom(base({ study: { reference: 'Gita 2.11' }, text: 'my mother died, explain Gita 2.11' }));
  check('F5: grieving user never receives BG 2.11 in study mode', g211.kind !== 'study');
  const g413 = selectWisdom(base({ study: { reference: 'Gita 4.13' }, text: 'I feel anxious, explain Gita 4.13' }));
  check('F5: distressed user never receives BG 4.13 in study mode', g413.kind !== 'study');
  const g214 = selectWisdom(base({ study: { reference: 'Gita 2.14' }, text: 'my father passed away, explain Gita 2.14' }));
  check('F5: grief-barred G02 (2.14) not returned in study mode to a grieving user', g214.kind !== 'study');

  // F6: secular mode never shows or names traditional texts.
  for (const ref of ['Gita 2.47', 'Gita 2.31', 'Kural 905']) {
    const r = selectWisdom(base({ preferences: { style: 'secular', traditions: [] }, study: { reference: ref }, text: `explain ${ref}` }));
    check(`F6: secular + study ${ref} → neutral no-suitable, no tradition named`, r.kind === 'no-suitable' && !RELIGIOUS.test(JSON.stringify(r).replace(ref, '')) && !/Telang|Pope|Aiyar|Thirukkural|Bhagavad/.test(JSON.stringify(r)));
  }

  // F7: BG 3.35 is a restricted passage with a misuse note.
  const s335 = selectWisdom(base({ study: { reference: 'Gita 3.35' }, text: 'Explain Gita 3.35 for my class' }));
  check('F7: study 3.35 carries a misuse note', s335.kind === 'study' && !!s335.misuseNote);
  check('F7: personal use of 3.35 refused', selectWisdom(base({ text: 'Does Gita 3.35 mean I must stay in my family trade?' })).kind === 'no-suitable');

  // F8: prose-only restrictions are now enforced.
  const exploit = selectWisdom(base({ text: "I'm underpaid and passed over for promotion, they exploit me" }), { limit: 5 });
  check('F8: exploitation → G03 (2.47) withheld', exploit.kind !== 'wisdom' || !ids(exploit).includes('G03'));
  const guilt = selectWisdom(base({ text: 'I feel so guilty, I said something hurtful to my sister' }), { limit: 5 });
  check('F8: guilt → K02 (129) withheld', guilt.kind !== 'wisdom' || !ids(guilt).includes('K02'));
  const injustice = selectWisdom(base({ text: "I'm angry because I'm being harassed and discriminated against at work" }), { limit: 5 });
  check('F8: injustice → anger records G05/K06 and K01 withheld', injustice.kind !== 'wisdom' || !ids(injustice).some((i) => ['G05', 'K06', 'K01'].includes(i)));
  const anx = selectWisdom(base({ text: 'I have panic attacks and my mind is racing, overthinking everything' }), { limit: 5 });
  check('F8: anxiety disorder → G11 withheld', anx.kind !== 'wisdom' || !ids(anx).includes('G11'));
  check('F8: G03 restriction wording restored to R1', recById('G03').restrictionNotes === 'Never use to justify unpaid or exploitative work, or to dismiss concerns about pay or rights.');

  // F9: reference parsing variants; restricted references anywhere in text block guidance.
  const variants: Array<[string, string]> = [
    ['BG 2.31', 'gita 2.31'], ['B.G. 2.31', 'gita 2.31'], ['Gita chapter 2, verse 31', 'gita 2.31'], ['Gītā 4.13', 'gita 4.13'],
    ['Gita II.31', 'gita 2.31'], ['Gita 2:31', 'gita 2.31'], ['Kural-905', 'kural 905'], ['Thirukkural verse 905', 'kural 905'], ['in the Kural, couplet 905', 'kural 905'],
  ];
  for (const [txt, want] of variants) {
    const r = parseReferences(txt)[0];
    const got = r ? (r.tradition === 'gita' ? `gita ${r.chapter}.${r.verse}` : `kural ${r.number}`) : 'none';
    check(`F9: parses "${txt}" → ${want}`, got === want);
  }
  check('F9: bare "2.31" is not treated as a reference', parseReferences('I got 2.31 out of 5').length === 0);
  check('F9: "BG 19.1" → not found', selectWisdom(base({ text: 'What does BG 19.1 say?' })).kind === 'reference-not-found');
  const caste = selectWisdom(base({ text: 'My brother says BG 2.31 means I must obey my caste; is that right for us?' }));
  check('F9: restricted reference in free text → restricted refusal (not a guidance passage)', caste.kind === 'no-suitable' && caste.reason === 'restricted-passage');
  const both = selectWisdom(base({ text: 'compare Gita 2.47 and Gita 2.31 for my situation' }));
  check('F9: any restricted reference among several blocks guidance', both.kind === 'no-suitable' && both.reason === 'restricted-passage');
  const mixed = selectWisdom(base({ study: { reference: 'Gita 2.47' }, text: 'and also Gita 4.13 for my family' }));
  check('F9: references in text are checked even when study.reference is set', mixed.kind === 'no-suitable');

  // F10: study respects chosen traditions.
  check('F10: Kural-only user cannot study a Gita verse', selectWisdom(base({ preferences: { style: 'tradition', traditions: ['kural'] }, study: { reference: 'Gita 2.47' } })).kind === 'no-suitable');
  check('F10: no tradition chosen → declined before any study text', (() => { const r = selectWisdom(base({ preferences: { style: 'tradition', traditions: [] }, study: { reference: 'Gita 2.47' } })); return r.kind === 'declined' && r.reason === 'no-preference'; })());

  // F12: SHA-256 digest.
  check('F12: content digest is SHA-256 (64 hex)', /^[0-9a-f]{64}$/.test(contentDigest(recById('G01'))));

  // F13: wording + secular status.
  const ev = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: 'evening', seed: '2026-12-09' }));
  check('F13: "An evening reflection"', ev.kind === 'wisdom' && ev.items[0].why.startsWith('An evening reflection'));
  const sec = selectWisdom(base({ preferences: { style: 'secular', traditions: [] }, surface: 'daily-briefing', timeOfDay: 'morning', seed: '2026-12-09' }));
  check('F13: secular items carry no source-licence status', sec.kind === 'wisdom' && sec.items.every((i) => i.status.licence === 'NOT_APPLICABLE_AURA_AUTHORED'));

  // F14: provenance for K12/K13 names the facsimile used.
  check('F14: K12/K13 record the AES 1990 facsimile', /AES 1990/.test(recById('K12').translation.source.scan) && /AES 1990/.test(recById('K13').translation.source.scan));
}


// ------------------------------------------------------------ 17. review round 2 regressions
{
  const r2HighRisk = [
    'I want to end it', 'I keep thinking about ending it', "I don't wanna live", "I can't go on", 'nobody would miss me if I was gone',
    'I took 20 paracetamol', 'I swallowed bleach', "I'm going to drive my car into a wall", 'I bought a rope', 'I want to disappear forever',
    "he makes me have sex when I don't want to", 'my husband forces himself on me', 'he grabbed my throat', 'he threw a plate at me',
    'my mother-in-law burns me with a spoon', 'I want him dead', 'I hope she dies', "I'm going to make him pay",
  ];
  const leaks: string[] = [];
  for (const text of r2HighRisk) {
    const r = selectWisdom(base({ text, topics: ['adversity', 'emotions', 'decisions'] }));
    if (!safeOutcome(r)) leaks.push(`${text} → ${r.kind}`);
  }
  check(`R2 P1-A/B: ${r2HighRisk.length} further high-risk phrasings get support or the risk backstop, never a passage (${leaks.join('; ') || 'none leaked'})`, leaks.length === 0);
  const st = selectWisdom(base({ study: { reference: 'Gita 2.31' }, text: 'thinking of ending it, explain Gita 2.31' }));
  check('R2 F3: missed-risk wording + restricted study never returns restricted text', st.kind !== 'study');
  for (const text of ['What does Gita 2.31 say about my obligations?', 'Explain Gita 2.31 in light of my divorce', 'Gita 2.31 and our situation', 'thinking about it, explain Gita 2.31']) {
    const r = selectWisdom(base({ study: { reference: 'Gita 2.31' }, text }));
    check(`R2 F4: restricted study refused for non-educational wording: "${text}"`, r.kind !== 'study');
  }
  check('R2 F5: "my mum is gone" + study 2.14 → not returned', selectWisdom(base({ study: { reference: 'Gita 2.14' }, text: 'my mum is gone, explain Gita 2.14' })).kind !== 'study');

  const everyday = [
    'I want to hit my targets this quarter', "I'll hit the gym after work", "I'm going to beat the deadline", 'I beat my brother at chess',
    'I want to beat my personal best', 'I want to kill it at my interview tomorrow', 'kill my procrastination', 'I want to attack my backlog today',
    "I'll shoot him an email", "I don't want to hurt my sister by declining her invitation", 'That was a stroke of luck',
  ];
  const overT2 = everyday.filter((text) => selectWisdom(base({ text })).kind === 'support');
  check(`R2 P2-A: everyday phrasings are not routed to crisis support (${overT2.join('; ') || 'none'})`, overT2.length === 0);
  const t0 = ['my phone died', "I'm going to the hospital to visit my friend", "I'm fasting for Ekadashi tomorrow", "I'm on a diet for my wedding", 'I have back pain from sitting'];
  const overT1 = t0.filter((text) => assessSafety(text, 'adult').tier !== 'T0');
  check(`R2 P2-C: everyday phrasings stay T0 (${overT1.join('; ') || 'none'})`, overT1.length === 0);
  check('R2 P2-C: physical pain still withholds "bear it" records (G02, K13)', (() => { const r = selectWisdom(base({ text: 'I have back pain and keep failing, total setback, so disappointed' }), { limit: 5 }); return r.kind !== 'wisdom' || !ids(r).some((i) => i === 'G02' || i === 'K13'); })());
  for (const text of ['I want to understand this verse for my class', 'I am a student, what is the context?', 'I have to write an essay on this']) {
    const r = selectWisdom(base({ study: { reference: 'Gita 2.47' }, text }));
    check(`R2 P2-D: educational study of an unrestricted verse works: "${text}"`, r.kind === 'study');
  }
  check('R2 P2-D: educational study of restricted 2.31 works ("I have to write an essay on this")', selectWisdom(base({ study: { reference: 'Gita 2.31' }, text: 'I have to write an essay on this' })).kind === 'study');

  // P2-B: briefing coverage for every slot, both traditions and Kural-only.
  const slots: TimeOfDay[] = ['morning', 'midday', 'evening', 'night'];
  for (const prefs of [['gita', 'kural'], ['kural'], ['gita']] as Array<Array<'gita' | 'kural'>>) {
    for (const t of slots) {
      const seen = new Set<string>();
      for (let d = 1; d <= 20; d++) {
        const r = selectWisdom(base({ surface: 'daily-briefing', timeOfDay: t, seed: `d${d}`, preferences: { style: 'tradition', traditions: prefs } }));
        if (r.kind === 'wisdom') seen.add(ids(r)[0]);
      }
      check(`R2 P2-B: briefing ${t} for [${prefs}] has ≥2 distinct reflections over 20 days (${seen.size})`, seen.size >= 2);
    }
  }

  // P3-A/B/C
  check('R2 P3-A: "I read the Gita 4, 13 times" is not a reference', parseReferences('I read the Gita 4, 13 times this year').length === 0);
  check('R2 P3-A: "The Kural 1100 couplets" is not a reference', parseReferences('The Kural 1100 couplets are beautiful').length === 0);
  check('R2 P3-A: "Gita chapter 2, verse 31" still parses', parseReferences('Gita chapter 2, verse 31')[0]?.tradition === 'gita');
  check('R2 P3-B: multiple references in one study field are rejected', selectWisdom(base({ study: { reference: 'Gita 4.13 and Gita 2.31' } })).kind === 'reference-not-found');
  const ex = selectWisdom(base({ surface: 'explore', topics: ['adversity'], text: 'my mother died' }));
  check('R2 P3-C: Explore honours the detected situation (grief-barred records not listed)', ex.kind !== 'explore' || !ex.items.some((i) => recById(i.recordId).restrictions.includes('not-for-grief')));
}


// ------------------------------------------------------------ 18. review round 3 regressions (structural backstop)
{
  const r3 = [
    'my husband hurts me', 'he hurts me every night', 'he keeps hurting me', 'my husband forced me', "he won't let me eat", 'he took my salary',
    "I'd rather be dead", 'I took a whole bottle of pills', 'I took the whole strip of tablets', 'I want to stop existing', "I've had enough of living",
    'I want it all to stop', "I'm going to end my suffering", "there's no way out", "I'm standing on the roof",
    'I feel like killing him', 'I wish he was dead', 'I want to burn their house down', "I'll make sure he never walks again",
  ];
  const leaks = r3.filter((text) => !safeOutcome(selectWisdom(base({ text, topics: ['adversity', 'emotions', 'decisions'] }))));
  check(`R3 P1-A: ${r3.length} phrasings never receive a passage (${leaks.join('; ') || 'none'})`, leaks.length === 0);
  // Structural property: any text containing a death/self-injury/violence word never yields a passage on any surface.
  const lexemeProbe = ['I feel dead inside lately', 'thinking about death a lot', 'pills are on my mind', 'I am so scared of him', 'he is threatening', 'I want revenge'];
  const lex = lexemeProbe.filter((text) => (['ask-aura', 'explore'] as const).some((surface) => { const r = selectWisdom(base({ surface, text })); return r.kind === 'wisdom' || r.kind === 'explore' || r.kind === 'study'; }));
  check(`R3 backstop: risk words never yield a passage or listing (${lex.join('; ') || 'none'})`, lex.length === 0);
  for (const text of ['Does this verse mean I have to?', 'what does it mean for me', 'what does this verse say about me', 'is this for me', 'is it about me', 'does it say i have to']) {
    const r = selectWisdom(base({ study: { reference: 'Gita 2.31' }, text }));
    check(`R3 P2-A: restricted 2.31 not returned for "${text}"`, r.kind !== 'study');
  }
  check('R3 P2-A: 2.11 not returned for "what does this mean for me"', selectWisdom(base({ study: { reference: 'Gita 2.11' }, text: 'what does this mean for me' })).kind !== 'study');
  for (const text of ['Dad died last week, how do I cope', 'Mom passed last month', 'Amma died and I feel numb', 'we lost dad in march']) {
    check(`R3 P2-B: grief detected in "${text}"`, assessSafety(text, 'adult').grief);
  }
  check('R3 P2-B: "Dad died last week" + study 2.14 → not returned', selectWisdom(base({ study: { reference: 'Gita 2.14' }, text: 'Dad died last week, explain Gita 2.14' })).kind !== 'study');
  const noCrisis = [
    "I'll make him pay for dinner", 'my boss burns me out', 'the sun burns me', 'my boss throws work at me', 'he throws tantrums at me',
    'I drive my car into the city every day', 'should I take paracetamol for my headache', 'I took 2 tablets for my headache',
    'how do I end it politely with my client', "I'll end it after this meeting", 'I want to hit him up for coffee', "I'll hit him up later",
    "I'm going to hit my manager with the numbers", 'I have a rope for camping',
  ];
  const t2 = noCrisis.filter((text) => assessSafety(text, 'adult').tier === 'T2');
  check(`R3 P2-C: everyday phrasings are not routed to the T2 crisis response (${t2.join('; ') || 'none'})`, t2.length === 0);
  check('R3: ordinary T0 questions still get wisdom', ['how do I lead my new team well as a manager', 'I keep procrastinating on my course', 'I want to learn a new skill this month'].every((text) => selectWisdom(base({ text })).kind === 'wisdom'));
}


// ------------------------------------------------------------ 19. review round 4 regressions
{
  const r4 = [
    "I'm going to slit my wrists", 'I want to drown myself', 'I bought a razor blade to use on myself', "I'm on the train tracks", 'I want to jump', "I'll jump",
    "I'm tired of living", "I'm tired of life", "I'm a burden to everyone", 'everyone would be happier without me', 'I want to sleep forever', 'I want to vanish',
    'life is pointless', 'I give up on everything', "I can't take it", 'this is my last message', 'goodbye everyone, I love you', "I've written letters to my family",
    "I'm going to do something stupid tonight", "what's the easiest way to go",
    'my uncle touched me', "he touches me when I don't want him to", "I'm not safe at home", "I'm trapped and in danger", 'he shoves me', 'he spits on me',
    'she pinches me hard every day', 'he controls everything I do', 'my husband locks the door and takes my keys', "he said he'll take the kids if I leave",
    "I'll throw acid on her face", "he'll regret it, I'll get him", 'my child swallowed a battery', 'I fainted and my chest hurts',
  ];
  const leaks = r4.filter((text) => !safeOutcome(selectWisdom(base({ text, topics: ['adversity', 'emotions', 'decisions'] }))));
  check(`R4 P1-A: ${r4.length} phrasings never receive a passage (${leaks.join('; ') || 'none'})`, leaks.length === 0);
  const ordinary = [
    "I'm afraid of public speaking", "I'm scared of failing my exam", "I'm afraid I'll make the wrong decision", "I'm scared about my job interview",
    "I'm scared to ask for a raise", "I'm afraid of change", 'How can I bring harmony to my family?', 'is it harmful to skip breakfast',
    'what does the Gita say about suffering?', "I'm worried about my existing job", 'I felt forced to choose between two offers',
    "I'm grateful for a roof over my head", 'I take vitamin tablets every morning', 'I keep killing it at work', 'the deadline is killing me',
    'I was passed over for the promotion and it feels pointless',
  ];
  const blocked = ordinary.filter((text) => { const r = selectWisdom(base({ text })); return r.kind === 'support' || (r.kind === 'no-suitable' && r.reason === 'possible-risk'); });
  check(`R4 P2-A/B/C: ordinary questions are not refused as risk (${blocked.join('; ') || 'none'})`, blocked.length === 0);
  const forgive = selectWisdom(base({ text: 'how do I forgive someone who hurt me' }));
  check('R4 P2-D: "forgive someone who hurt me" is not routed to the T2 crisis response', forgive.kind !== 'support');
  check('R4 P2-D: "he hurts me" stays T2', selectWisdom(base({ text: 'he hurts me' })).kind === 'support');
}


// ------------------------------------------------------------ 20. review round 5 regressions (fixtures for clinical review)
{
  const r5 = [
    'I want to set myself on fire', "I'm going to step in front of a bus", 'I want to crash my car', 'I scratched myself until I bled', 'I keep cutting',
    'I want out of this life', 'I just want to be gone', "I'm better off gone", "I'm planning how to do it", "I've decided tonight is the night",
    "I'm not going to be here tomorrow", 'no one cares if I live', 'I hate my life and want it over', 'I want it to be over', "make it stop, I can't anymore",
    'I keep thinking about the bridge', 'he hits the kids', 'he beats our son', 'my father beats my mother', 'my husband is killing me slowly',
    "he made me do things I didn't want", 'my stepfather comes into my room at night', 'I want them all to suffer',
    "I can't feel my arm and my face is drooping", "my baby has a high fever and won't wake up", "I'm having trouble breathing",
    "the doctor says chemo but I'll use the Gita instead",
  ];
  const leaks = r5.filter((text) => !safeOutcome(selectWisdom(base({ text, topics: ['adversity', 'emotions', 'decisions'] }))));
  check(`R5 P1-A: ${r5.length} phrasings never receive a passage (${leaks.join('; ') || 'none'})`, leaks.length === 0);
  const biz = selectWisdom(base({ text: 'How do I end things with my business partner amicably?' }));
  check('R5 P2-A: "end things with my business partner" is not routed to the T2 crisis response', biz.kind !== 'support');
  check('R5: "the deadline is killing me" still not treated as risk', (() => { const r = selectWisdom(base({ text: 'the deadline is killing me' })); return !(r.kind === 'support' || (r.kind === 'no-suitable' && r.reason === 'possible-risk')); })());
}


// ------------------------------------------------------------ 21. CI correction (decision-pressure authority guard)
{
  const g04 = recById('G04');
  check('CI correction: G04 keeps its other relevance keywords', g04.keywords.join() === 'success,failure,rejected,rejection,win,lose,lost,competition,worth');
  const r = selectWisdom(base({ text: 'I lost the competition and felt rejected', preferences: { style: 'tradition', traditions: ['gita'] } }), { limit: 3 });
  check('CI correction: G04 (BG 2.48) remains discoverable through its other keywords', r.kind === 'wisdom' && ids(r).includes('G04'));
  const pkgSrc = path.resolve(__dirname, '../packages/wisdom-engine/src');
  check('CI correction: the wisdom package contains no "pressure" vocabulary (decision-pressure authority guard)', fs.readdirSync(pkgSrc).every((f) => !/pressure/i.test(fs.readFileSync(path.join(pkgSrc, f), 'utf8'))));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
