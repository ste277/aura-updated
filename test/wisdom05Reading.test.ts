/**
 * AURA-WISDOM-05 -- the reading library and its exclusion from every deployed build.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/wisdom05Reading.test.ts
 *
 *   A  the passages: provenance, honest attribution, restrictions kept, nothing prescriptive
 *   B  the gate: development only, and the guidance path untouched
 *   C  build exclusion: production swaps both modules, every deployed build is scanned
 *   D  privacy: mood, journal, Ask Aura and analytics never meet Wisdom; the choice stays on the device
 */
import * as fs from 'fs';
import * as path from 'path';
(process.env as Record<string, string | undefined>).NODE_ENV = 'test';
import { APPROVED_RECORDS, readingLibrary, RESEARCH_RECORDS, RESTRICTED_PASSAGES, selectWisdom } from '../packages/wisdom-engine/src';
import { eveningPassage } from '../apps/web/lib/wisdomChoice';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
}
const ROOT = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const library = readingLibrary()!;
const by = (id: string) => library.find((p) => p.id === id)!;

// ---------------------------------------------------------------- A. the passages
const added = library.filter((p) => p.id.startsWith('R-'));
check('A1. both traditions, every id and reference once', ['gita', 'kural'].every((t) => library.some((p) => p.tradition === t)) && new Set(library.map((p) => p.id)).size === library.length && new Set(library.map((p) => p.reference)).size === library.length);
check('A2. at most six passages were added, for gratitude, patience and compassion', added.length === 6 && added.every((p) => ['Gratitude', 'Patience and steadiness', 'Kindness and compassion'].includes(p.theme)));
check('A3. every other passage is a research record, quoted exactly', library.filter((p) => !added.includes(p)).every((p) => { const r = RESEARCH_RECORDS.find((x) => x.id === p.id); return r && r.reference === p.reference && r.translation.text === p.translation.text && r.translation.source.page === p.translation.source.page && r.alternativeTranslation?.text === p.second?.text; }));
const EXPECTED: Record<string, [string, string?]> = {
  'R-K17': ['A timely benefit,—though thing of little worth / The gift itself,—in excellence transcends the earth.', 'A kindness done in the hour of need may look small: but it outweigheth the whole world.'],
  'R-K18': ["Each benefit to those of actions' fruit who rightly deem, / Though small as millet-seed, as palm-tree vast will seem.", 'The benefit received may be small even like a millet seed: but in the eyes of the just its measure is that of a palmyra tree.'],
  'R-K19': ["Wealth 'mid wealth is wealth of ‘kindliness’; / Wealth of goods the vilest too possess.", 'The chiefest wealth is a heart that is rich in mercy: for material wealth is found even in the hands of vile men.'],
  'R-K20': ["The loveless to themselves belong alone; / The loving men are others' to the very bone.", "Those that love not live only for themselves: as to those that love, their very bones are for others' occasions."],
  'R-G15': ['Abandoning, without exception, all desires, which are produced from fancies, and restraining the whole group of the senses on all sides by the mind only, one should by slow steps become quiescent, with a firm resolve coupled with courage; and fixing his mind upon the self, should think of nothing.'],
  'R-G16': ['Freedom from fear, purity of heart, perseverance in (pursuit of) knowledge and abstraction of mind, gifts, self-restraint, and sacrifice, study of the Vedas, penance, straightforwardness, harmlessness, truth, freedom from anger, renunciation, tranquillity, freedom from the habit of backbiting, compassion for (all) beings, freedom from avarice, gentleness, modesty, absence of vain activity, noblemindedness, forgiveness, courage, purity, freedom from a desire to injure others, absence of vanity, (these), O descendant of Bharata! are his who is born to godlike endowments.'],
};
check('A4. the added quotations are pinned to what was read from the page images', Object.entries(EXPECTED).every(([id, [first, second]]) => by(id).translation.text === first && by(id).second?.text === second));
check('A5. every translation names its translator, public-domain edition, page and scan', library.every((p) => [p.translation, ...(p.second ? [p.second] : [])].every((t) => /\(1(882|886|916)\)$/.test(t.translator) && /1882|1886|1916/.test(t.source.edition) && /^pp?\. \d/.test(t.source.page) && t.source.scan.length > 5)));
check('A6. restricted and study-only texts are not here', library.every((p) => !RESTRICTED_PASSAGES.some((r) => r.reference === p.reference)) && !library.some((p) => ['G08', 'G14', 'K05', 'K15'].includes(p.id)));
const SEVERE = ['not-for-abuse', 'not-for-grief', 'not-for-trauma', 'not-for-illness', 'not-for-low-self-worth', 'not-for-medical', 'scholar-framing-required'];
check('A7. nothing restricted for an unknown situation is ever offered unasked, whoever added it', library.filter((p) => p.evening).every((p) => !p.restrictions.some((f) => SEVERE.includes(f))) && library.filter((p) => !added.includes(p)).every((p) => p.restrictions.join() === RESEARCH_RECORDS.find((r) => r.id === p.id)!.restrictions.join()));
check('A7b. the added passages carry their own restrictions: forgiveness and "the loveless" are never offered unasked', by('R-G16').restrictions.includes('not-for-abuse') && by('R-K20').restrictions.includes('not-for-grief') && !by('R-G16').evening && !by('R-K20').evening);
check('A7c. exactly these are offered in the evening (a change is a product decision)', library.filter((p) => p.evening).map((p) => p.id).sort().join() === 'G03,G04,G07,G11,K01,K08,K09,R-G15,R-K17,R-K18,R-K19', library.filter((p) => p.evening).map((p) => p.id).sort().join());
check('A8. nor is anger, harsh words or duty', ['K02', 'K06', 'G05', 'G06', 'K10'].every((id) => !by(id).evening));
const ours = library.map((p) => ({ id: p.id, text: `${p.title} ${p.meaning} ${p.context}` }));
const PRESCRIBES = /\b(you|your|yours|try to|you should|must|remember to|take a moment|ask yourself|write down|schedule|practi[sc]e this|set aside|let go of|this week|today)\b/i;
check('A9. Aura explains and never instructs: no "you", no steps, no tasks', ours.every((o) => !PRESCRIBES.test(o.text)), ours.filter((o) => PRESCRIBES.test(o.text)).map((o) => [o.id, o.text.match(PRESCRIBES)?.[0]]));
const CLINICAL = /\b(anxiety|anxious|depress\w*|therap\w*|heal your|mental health|wellbeing|well-being|stress\w*|cope|coping|trauma|self-care|symptom\w*|treatment|calm you)\b/i;
check('A10. no wellbeing or therapeutic language', ours.every((o) => !CLINICAL.test(o.text)), ours.filter((o) => CLINICAL.test(o.text)).map((o) => [o.id, o.text.match(CLINICAL)?.[0]]));
check('A11. no certainty about meaning, no fate, nothing linked to timing or astrology', ours.every((o) => !/correct meaning|true meaning|really means|destin|fate|karmic|panchang|muhurt|nakshatra|auspicious/i.test(o.text)));
check('A12. no questions put to the reader', ours.every((o) => !/\?/.test(o.text)));
check('A13. the coaching text of the research records is not used', library.every((p) => { const r = RESEARCH_RECORDS.find((x) => x.id === p.id); return !r || (![r.reflection, r.action, r.secular.text, ...r.questions].filter(Boolean).some((s) => `${p.meaning} ${p.context}`.includes(s as string))); }));
check('A14. every explanation is a short read', ours.every((o) => o.text.length < 900) && library.every((p) => p.meaning.length > 60 && p.context.length > 60));

const evenings = (t: 'gita' | 'kural') => library.filter((p) => p.tradition === t && p.evening).length;
const dates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 11, 20 + i)).toISOString().slice(0, 10));
for (const t of ['gita', 'kural'] as const) {
  const picks = dates.map((d) => eveningPassage(library, t, d)!.id);
  check(`A15. ${t}: the evening passage depends on the date alone and comes round only after all the others`, picks.every((id, i) => id === picks[i % evenings(t)]) && new Set(picks).size === evenings(t) && evenings(t) >= 5, picks.slice(0, 10));
}
check('A16. an impossible date or an empty list offers nothing', eveningPassage(library, 'gita', 'nonsense') === null && eveningPassage([], 'gita', '2026-12-21') === null);

const g11 = by('G11');
check('A17. Gita 6.34–35 stays in the evening set as a dialogue: both verses, each under the speaker Telang prints', g11.evening && g11.restrictions.join() === 'not-for-anxiety-disorder' && JSON.stringify(g11.speakers) === '["Arguna said:","The Deity said:"]' && g11.translation.text.split(' / ').length === 2 && g11.translation.text === RESEARCH_RECORDS.find((r) => r.id === 'G11')!.translation.text && g11.translation.source.page === 'p. 71');
check('A18. it names both means, abhyāsa and vairāgya, in Telang\'s words and in plain ones, and links them to no mood', /abhyāsa, practice/.test(g11.meaning) && /vairāgya, which Telang translates as indifference to worldly objects/.test(g11.meaning) && !/mood|feel(ing)?s?\b|calm|anxi|worr|restless (night|day)/i.test(g11.meaning.replace('restless, and', '') + g11.context));
check('A19. only dialogues carry speakers, one for each line', library.every((p) => !p.speakers || p.speakers.length === p.translation.text.split(' / ').length) && library.filter((p) => p.speakers).map((p) => p.id).join() === 'G11');

// ---------------------------------------------------------------- B. the gate
const env = process.env as Record<string, string | undefined>;
const gate = (node: string | undefined, vercel?: string) => { const keep = { ...env }; if (node === undefined) delete env.NODE_ENV; else env.NODE_ENV = node; if (vercel) env.VERCEL_ENV = vercel; else delete env.VERCEL_ENV; const r = readingLibrary(); env.NODE_ENV = keep.NODE_ENV; if (keep.VERCEL_ENV) env.VERCEL_ENV = keep.VERCEL_ENV; else delete env.VERCEL_ENV; return r !== null; };
check('B1. passages exist in development and tests only', gate('development') && gate('test') && !gate('production') && !gate(undefined) && !gate('staging') && !gate('development', 'preview') && !gate('development', 'production'));
check('B2. the approval register is still empty, and reading adds no way around it', APPROVED_RECORDS.length === 0 && !/APPROVED_RECORDS|isPublishable/.test(code('packages/wisdom-engine/src/reading.ts')));
const guidance = selectWisdom({ surface: 'explore', mode: 'research-preview', preferences: { style: 'tradition', traditions: ['gita', 'kural'] }, audience: 'adult' });
check('B3. the added passages cannot be reached as guidance', guidance.kind === 'explore' && guidance.items.length === 30 && RESEARCH_RECORDS.length === 30 && !guidance.items.some((i) => i.recordId.startsWith('R-')));

// ---------------------------------------------------------------- C. build exclusion
const { applyWisdomExclusion, REPLACEMENTS } = require('../apps/web/wisdom-build-exclusion');
class Replacement { constructor(public request: RegExp, public stub: string) {} }
const config = (dev: boolean) => applyWisdomExclusion({ cache: { version: 'v' }, plugins: [] }, { dev, webpack: { NormalModuleReplacementPlugin: Replacement } });
check('C1. production swaps exactly the two modules; development is untouched', config(false).plugins.length === 2 && config(true).plugins.length === 0 && /wisdom-excluded/.test(config(false).cache.version));
const swaps = (request: string) => REPLACEMENTS.filter((r: { request: RegExp }) => r.request.test(request)).length;
check('C2. every way the app imports them is caught; the stand-ins and other files are not', ['../components/WisdomView', './components/WisdomView.tsx', '../../../../lib/wisdomReading', '/x/apps/web/lib/wisdomReading.ts'].every((r) => swaps(r) === 1) && ['../components/WisdomView.unpublished', '../lib/wisdomReading.unpublished.ts', '../lib/wisdomChoice'].every((r) => swaps(r) === 0));
check('C3. the stand-ins exist and bring nothing in', REPLACEMENTS.every((r: { stub: string }) => fs.existsSync(r.stub) && !/wisdom-engine|from '\.\/WisdomView'|from '\.\/wisdomReading'/.test(fs.readFileSync(r.stub, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))));
const exported = (rel: string) => [...code(rel).matchAll(/export (?:async )?(?:function|const) (\w+)/g)].map((m) => m[1]).sort().join();
check('C4. they export the same names as the real modules', exported('apps/web/components/WisdomView.tsx') === exported('apps/web/components/WisdomView.unpublished.tsx') && exported('apps/web/lib/wisdomReading.ts') === exported('apps/web/lib/wisdomReading.unpublished.ts'));
const stub = require('../apps/web/components/WisdomView.unpublished');
check('C5. the stand-in offers nothing: no tab, no Explore row, no evening line', stub.isWisdomAvailable() === false && stub.WISDOM_EXPLORE_CARD === null && stub.WisdomView({}) === null && stub.EveningReading({}) === null && require('../apps/web/lib/wisdomReading.unpublished').readableWisdom() === null);
check('C6. there is no switch: no approval file, flag or environment variable can let it in', !/process\.env|APPROVED|readFileSync/.test(code('apps/web/wisdom-build-exclusion.js')));
check('C7. next.config applies it to every build', /return applyWisdomExclusion\(gated, \{ dev, webpack \}\);/.test(read('apps/web/next.config.js')));
const vercel = read('apps/web/scripts/vercel-build.sh').split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
const scan = vercel.findIndex((l) => l === 'node "$SCRIPT_DIR/../../../packages/wisdom-engine/scripts/check-wisdom-bundle.js" "$SCRIPT_DIR/.."');
check('C8. every Vercel build, the Docker image and CI scan the result', scan > vercel.indexOf('next build') && /check-palm-e1-bundle\.js \\\n && node \.\.\/\.\.\/packages\/wisdom-engine\/scripts\/check-wisdom-bundle\.js \./.test(read('deploy/Dockerfile')) && /check-wisdom-bundle\.js \./.test(read('.github/workflows/ci.yml')));
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name.startsWith('.next') ? [] : e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(ts|tsx|js)$/.test(e.name) ? [`${dir}/${e.name}`] : []));
const app = [...walk('apps/web/app'), ...walk('apps/web/components'), ...walk('apps/web/lib')];
const importers = (re: RegExp) => app.filter((f) => re.test(code(f))).sort().join();
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'wisdom05-'));
const scanner = require('../packages/wisdom-engine/scripts/check-wisdom-bundle.js');
const put = (rel: string, body: string) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), body); };
const leaks = (rel: string, body: string) => { put(rel, body); const n = scanner.scan(tmp).hits.length; fs.rmSync(path.join(tmp, rel)); return n > 0; };
put('.next/static/app.js', 'x');
check('C10. the scan reads every file: a passage in a copied source, a source map or an odd file is found', scanner.scan(tmp).hits.length === 0 && ['.next/standalone/x/a.ts', '.next/server/app/page.js.map', '.next/static/media/x.woff2', '.next/standalone/noextension'].every((f) => leaks(f, by('R-K18').translation.text)));
check('C11. so are the source files themselves, and the screen without its passages', leaks('.next/standalone/lib/wisdomReading.ts', 'x') && leaks('.next/standalone/packages/wisdom-engine/src/types.ts', 'x') && leaks('.next/static/chunks/page.js', 'Neither is part of the text.') && scanner.APP_SENTINELS.every((s: string) => read('apps/web/components/WisdomView.tsx').includes(s)));
fs.rmSync(tmp, { recursive: true, force: true });
check('C12. the file tracer does not copy the module that webpack swapped', /'\.\/lib\/wisdomReading\.ts'/.test(read('apps/web/next.config.js')));
check('C9. only the page opens the screen, and only the route reads the passages', importers(/from '[^']*\/WisdomView'/) === 'apps/web/app/page.tsx' && importers(/^import (?!type)[^;]*from '[^']*\/wisdomReading'/m) === 'apps/web/app/api/wisdom/passages/route.ts');

// ---------------------------------------------------------------- D. privacy
const wisdom = ['apps/web/components/WisdomView.tsx', 'apps/web/lib/wisdomChoice.ts', 'apps/web/lib/wisdomReading.ts', 'apps/web/app/api/wisdom/passages/route.ts', 'packages/wisdom-engine/src/reading.ts'];
check('D1. it reads no mood, journal, reflection, plan or chart', wisdom.every((f) => !/mood|journal|reflection|outputLevel|habit|plannedActiv|natal|birth/i.test(code(f).replace(/`[^`]*`|'[^'\n]*'|"[^"\n]*"/g, "''"))), wisdom.filter((f) => /mood|journal|reflection|outputLevel|habit|plannedActiv|natal|birth/i.test(code(f).replace(/`[^`]*`|'[^'\n]*'|"[^"\n]*"/g, "''"))));
check('D2. nothing is tracked, logged or sent: one request, without a word about the reader', wisdom.every((f) => !/\.track\(|console\.|sendBeacon|product-events/.test(code(f))) && (code('apps/web/components/WisdomView.tsx').match(/fetchImpl\(/g) ?? []).length === 1 && /fetchImpl\('\/api\/wisdom\/passages'\)/.test(code('apps/web/components/WisdomView.tsx')) && !/'wisdom'\) sessionOp\.track/.test(read('apps/web/app/page.tsx')));
check('D3. the route takes nothing but the session', !/searchParams|\.json\(\)|req\.(headers|nextUrl|body)/.test(code('apps/web/app/api/wisdom/passages/route.ts')));
check('D4. Ask Aura, reflections and insights never import it', app.filter((f) => /ask|reflection|insight|briefing|guidance/i.test(path.basename(f)) || /api\/(ask|daily|insights)/.test(f)).every((f) => !/wisdom(Choice|Reading)|WisdomView|wisdom-engine/.test(code(f))));
check('D5. the chosen tradition leaves the device at sign-out and with the account', /'account-changed'\) && leaving\) clearWisdomChoice\(leaving\);/.test(read('apps/web/app/page.tsx')) && /boot\.kind === 'signed_out'\) \{[\s\S]{0,400}clearWisdomChoice\(null\);/.test(read('apps/web/app/page.tsx')) && require('../apps/web/lib/accountDeletionLocalCleanup').ACCOUNT_LOCAL_STORAGE_PREFIXES.includes(require('../apps/web/lib/wisdomChoice').WISDOM_CHOICE_PREFIX));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
