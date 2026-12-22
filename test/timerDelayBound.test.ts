/**
 * Home refresh timers never get a delay a timer cannot hold (AURA CI 2026-12-22: a page clock 25 days behind the
 * server made Home's briefing refresh fire at once and reload itself in a loop, 94 requests in 15 s).
 *   npx ts-node test/timerDelayBound.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { boundedTimerDelay, MAX_TIMER_DELAY_MS } from '../apps/web/lib/timerDelay';

let failed = 0;
const check = (name: string, ok: boolean) => { if (!ok) failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`); };
const DAY = 86_400_000;
const now = Date.parse('2026-11-27T06:35:00Z');
check('T1 a normal future instant keeps its delay', boundedTimerDelay(now + 5 * 60_000, now) === 5 * 60_000);
check('T2 exactly the largest delay a timer can hold is kept', boundedTimerDelay(now + MAX_TIMER_DELAY_MS, now) === MAX_TIMER_DELAY_MS);
check('T3 one millisecond more gets no timer (it would fire at once)', boundedTimerDelay(now + MAX_TIMER_DELAY_MS + 1, now) === null);
check('T4 a device clock 25 days behind gets no timer', boundedTimerDelay(now + 25 * DAY, now) === null);
check('T5 due, past or unknown instants get no timer', boundedTimerDelay(now, now) === null && boundedTimerDelay(now - 1, now) === null && boundedTimerDelay(NaN, now) === null);
const strip = (s: string) => s.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const page = strip(fs.readFileSync(path.join(__dirname, '../apps/web/app/page.tsx'), 'utf8'));
const home = strip(fs.readFileSync(path.join(__dirname, '../apps/web/components/HomeDashboard.tsx'), 'utf8'));
check('W1 Home\'s briefing refresh timer is bounded and skipped when out of range', /const delayMs = boundedTimerDelay\(Math\.min\(\.\.\.futureTimestamps\), now\);\s*if \(delayMs === null\) return undefined;/.test(page));
check('W2 the green-light expiry timer is bounded', /const delay = boundedTimerDelay\(greenLightExpiryMs, Date\.now\(\)\);/.test(home) && !/setTimeout\(checkNow, greenLightExpiryMs - Date\.now\(\)\)/.test(home));
console.log(failed ? 'SOME TIMER BOUND CHECKS FAILED' : 'All timer bound checks passed.');
process.exit(failed ? 1 : 0);
