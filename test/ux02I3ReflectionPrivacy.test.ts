/**
 * AURA-UX-02-I3 -- who may touch the private check-in. A source guard: the journal text has no path to Ask Aura, an
 * AI provider, analytics, logs or device storage. The behaviour itself is in ux02I3ReflectionDb and the jsdom suite.
 *
 *   npx ts-node test/ux02I3ReflectionPrivacy.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { MOODS, OUTPUT_LEVELS, checkReflectionPatch } from '../apps/web/lib/reflectionRules';
import { validateProductEvent } from '../apps/web/lib/productEvents';

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.next', '.next-dev', 'dist', 'build', 'test', 'tests', '.git', 'android', 'ios']);
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : sources(path.join(dir, e.name));
    return /\.(ts|tsx|js|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : [];
  });
}
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const files = ['apps', 'packages'].flatMap((d) => sources(path.join(ROOT, d))).map((f) => ({ rel: path.relative(ROOT, f), code: strip(fs.readFileSync(f, 'utf8')) }));
const using = (pattern: RegExp) => files.filter((f) => pattern.test(f.code)).map((f) => f.rel).sort();
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify([...b].sort());

check('0. the scan covers the app, Ask Aura and the MCP server', files.length > 300 && using(/ask-aura/).length > 0 && files.some((f) => /mcp/i.test(f.rel)), files.length);

const table = using(/"DailyReflection"/);
check('1. only lib/db.ts reads or writes the table', same(table, ['apps/web/lib/db.ts']), table);
const readers = using(/\b(getDailyReflection|saveDailyReflection|listAllDailyReflectionsForExport|listEnergyCheckInsForInsights|listDailyReflectionHistory)\b/);
check('2. only the check-in, Insights and export routes use it: not Ask Aura, not the MCP server, not an AI provider', same(readers, ['apps/web/app/api/daily-assistant/insights/route.ts', 'apps/web/app/api/daily-assistant/reflection/history/route.ts', 'apps/web/app/api/daily-assistant/reflection/route.ts', 'apps/web/app/api/users/export/route.ts', 'apps/web/lib/db.ts']), readers);
const clients = using(/api\/daily-assistant\/reflection(?!\/moods)/);
check('3. only the reflection client requests it: not Insights, which asks for the moods alone', same(clients, ['apps/web/lib/reflectionClient.ts']), clients);
const clientUsers = using(/from '[^']*(reflectionClient|useReflectionDay|ReflectionEditor)'/);
check('3b. and only Home and My Reflections use that client: not Ask Aura, not Plan', same(clientUsers, ['apps/web/app/page.tsx', 'apps/web/components/HomeDashboard.tsx', 'apps/web/components/MyReflectionsView.tsx', 'apps/web/components/ReflectionEditor.tsx', 'apps/web/lib/useReflectionDay.ts']), clientUsers);
const insights = files.find((f) => f.rel === 'apps/web/components/InsightsView.tsx')!.code;
check('3c. Insights never shows or keeps the private words', !/notes|journal/i.test(insights));
const moodReaders = using(/\blistMoodHistory\b/);
check('3d. the moods alone are read by one route, and only Insights asks for them', same(moodReaders, ['apps/web/app/api/daily-assistant/reflection/moods/route.ts', 'apps/web/lib/db.ts']) && same(using(/reflection\/moods/), ['apps/web/components/InsightsView.tsx']), moodReaders);

const dbCode = files.find((f) => f.rel === 'apps/web/lib/db.ts')!.code;
const energyQuery = dbCode.slice(dbCode.indexOf('function listEnergyCheckInsForInsights'), dbCode.indexOf('function listAllDailyReflectionsForExport'));
check('4. the Insights query names its columns and none is the journal or the mood', /SELECT "reflectionDate"::text/.test(energyQuery) && !/notes|mood|\*/.test(energyQuery.split('FROM')[0].split('SELECT')[1]));

const moodQuery = dbCode.slice(dbCode.indexOf('function listMoodHistory'), dbCode.indexOf('function listEnergyCheckInsForInsights'));
check('4b. the mood query names its columns and none is the journal text', /SELECT "reflectionDate"::text AS "date", "mood" FROM/.test(moodQuery) && !/notes|\*/.test(moodQuery));

const counts = { completedCount: 1, missedCount: 0 };
const withPrivate = [{ notes: 'x' }, { mood: 'HEAVY' }, { journal: 'x' }].map((extra) => validateProductEvent('DAILY_REFLECTION_VIEWED', { ...counts, ...extra }).ok);
check('5. an analytics event carrying journal text or mood is refused; the same event without it is accepted', validateProductEvent('DAILY_REFLECTION_VIEWED', counts).ok && withPrivate.every((ok) => !ok), withPrivate);

const sw = strip(fs.readFileSync(path.join(ROOT, 'apps/web/public/sw.js'), 'utf8'));
const apiBranch = sw.slice(sw.indexOf("url.includes('/api/')"), sw.indexOf("url.includes('/api/')") + 1600);
check('6. the service worker answers /api from the network only', /fetch\(event\.request\)/.test(apiBranch) && !/caches?\.(match|put|open)|cache\.put/.test(apiBranch.split('return;')[0]));

const editorCode = ['apps/web/lib/unsavedChanges.ts', 'apps/web/components/UnsavedChangesDialog.tsx', 'apps/web/lib/reflectionRules.ts', 'apps/web/app/api/daily-assistant/reflection/route.ts', 'apps/web/app/api/daily-assistant/reflection/history/route.ts', 'apps/web/lib/reflectionClient.ts', 'apps/web/lib/useReflectionDay.ts', 'apps/web/components/ReflectionEditor.tsx', 'apps/web/components/MyReflectionsView.tsx'].map((rel) => files.find((f) => f.rel === rel)?.code ?? 'localStorage');
check('7. nothing in the check-in code stores on the device', editorCode.every((c) => !/localStorage|sessionStorage|indexedDB|caches/.test(c)));
check('7b. the screens never log or track: no text can reach a console or an event', editorCode.slice(5).every((c) => !/console\.|track\(|trackEvent/.test(c)));
check('7c. the browser is told not to remember the text', /autoComplete="off"/.test(editorCode[7]));
check("8. the route logs an error code, never an error object or the request", (editorCode[3].match(/console\./g) ?? []).length === 1 && /console\.error\(`\[daily-reflection\] \$\{action\} failed \(\$\{typeof code === 'string' \? code : 'no code'\}\)`\)/.test(editorCode[3]));

const moodOnly = MOODS.map((mood) => checkReflectionPatch({ mood }));
check('9. no mood ever produces an energy value', moodOnly.every((r) => r.ok && !('outputLevel' in r.value) && Object.keys(r.value).length === 1));
const energyOnly = OUTPUT_LEVELS.map((outputLevel) => checkReflectionPatch({ outputLevel }));
check('10. no energy value ever produces a mood', energyOnly.every((r) => r.ok && Object.keys(r.value).join() === 'outputLevel'));
const tooLong = checkReflectionPatch({ notes: 'Secret '.repeat(400), notesRevision: 0 });
check('11. a refusal never repeats the text', !tooLong.ok && !/Secret/.test(tooLong.error));

console.log(allPassed ? '\nALL REFLECTION PRIVACY CHECKS PASSED' : '\nSOME REFLECTION PRIVACY CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
