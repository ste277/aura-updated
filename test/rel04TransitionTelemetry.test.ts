/**
 * AURA-AUTH 39312 (A4; 39311 round-4 Low finding) -- a READ issued while the tab's account was unknown, and sent after
 * the session check verified a DIFFERENT account (A -> UNKNOWN -> B), returns B's data (the B3 contract) but must not
 * record "viewed" telemetry for B: it was not a deliberate view by B.
 *
 *   T1  the transport marks exactly that read (X-Aura-Account-Transition: 1); a read verified as the SAME account, a
 *       read from a verified tab and a first-load read (no account known before) are NOT marked
 *   T2  a write in that position is still never sent (unchanged)
 *   R1  GET /api/my-day/suggestions records DAY_BUILDER_SUGGESTIONS_VIEWED for an unmarked read, and records NOTHING for
 *       a marked read -- the response (B's suggestions) is the same either way
 *   N   negative controls: the f98cead0 transport (no mark) and the f98cead0 route (no check) each fail
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const Module = require('module');
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`); }
const tick = () => new Promise((r) => setTimeout(r, 15));
const U = 'http://localhost/api/my-day/suggestions';

async function transportCases(transportPath: string) {
  const { SessionStore } = require(path.join(WEB, 'lib', 'sessionStore'));
  const { createTransport } = require(transportPath);
  const rig = () => {
    const store = new SessionStore();
    const sent: Array<{ method: string; account: string | null; transition: string | null }> = [];
    const t = createTransport(store, async (input: any, init: any) => {
      const h = new Headers(init?.headers);
      sent.push({ method: String(init?.method ?? 'GET'), account: h.get('X-Aura-Expected-Account'), transition: h.get('X-Aura-Account-Transition') });
      return new Response('{}', { status: 200 });
    });
    const verify = (account: string) => { const tk = store.beginVerification(); store.completeVerification(tk, 'signed_in', { account, ref: 'ref-' + account }); };
    return { store, sent, t, verify };
  };
  const run = async (setup: (r: ReturnType<typeof rig>) => void, init: any, then: (r: ReturnType<typeof rig>) => void) => {
    const r = rig(); setup(r);
    const p = new Promise<any>((res) => r.t.dispatch(U, init, res));
    await tick(); then(r); const o = await p; await tick();
    return { sent: r.sent, o };
  };
  return {
    crossed: await run((r) => { r.verify('A'); r.store.invalidate(); }, undefined, (r) => r.verify('B')),
    same: await run((r) => { r.verify('A'); r.store.invalidate(); }, undefined, (r) => r.verify('A')),
    verified: await run((r) => { r.verify('B'); }, undefined, () => undefined),
    firstLoad: await run(() => undefined, undefined, (r) => r.verify('B')),
    write: await run((r) => { r.verify('A'); r.store.invalidate(); }, { method: 'POST' }, (r) => r.verify('B')),
  };
}

// The route handler with its data dependencies stubbed: the session is B; suggestions are non-empty; events captured.
async function routeCases(routeFile: string) {
  const events: any[] = [];
  const stub: Record<string, any> = {
    [path.join(WEB, 'lib', 'session')]: { SESSION_UNAVAILABLE: Symbol('u'), sessionUnavailableResponse: () => new Response(null, { status: 503 }), getSessionWithUserFromRequest: async () => ({ userId: 'user-b', user: { id: 'user-b', timezone: 'Asia/Kolkata' } }) },
    [path.join(WEB, 'lib', 'db')]: { getUserById: async () => null },
    [path.join(WEB, 'lib', 'myDayOrchestrator')]: { buildMyDay: async () => ({ agenda: [] }) },
    [path.join(WEB, 'lib', 'dayBuilderOrchestrator')]: { discoverDayBuilderIntentionCandidates: () => ({ intentionCandidates: [{ id: 'x' }] }), buildIntentionalDaySuggestions: async () => [{ id: 's1' }, { id: 's2' }] },
    [path.join(WEB, 'lib', 'behavioralProfileFetch')]: { buildBehavioralProfileForUser: async () => ({}) },
    [path.join(WEB, 'lib', 'behavioralAffinity')]: { activityDurationByActivityId: () => new Map() },
    [path.join(WEB, 'lib', 'activityPreferences')]: { listUserActivityPreferences: async () => [], preferredDurationByActivityId: () => new Map() },
    [path.join(WEB, 'lib', 'timezone')]: { getMinuteOfDayInTimezone: () => 600 },
    [path.join(WEB, 'lib', 'testTimeOverride')]: { resolveRequestNow: () => new Date('2026-12-02T06:00:00Z') },
    [path.join(WEB, 'lib', 'productEvents')]: { recordProductEvent: async (e: any) => { events.push(e); } },
  };
  const origLoad = Module._load;
  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (parent?.filename === routeFile && request.startsWith('.')) {
      const abs = path.resolve(path.dirname(parent.filename), request);
      if (stub[abs]) return stub[abs];
    }
    return origLoad.apply(this, [request, parent, isMain]);
  };
  try {
    delete require.cache[routeFile];
    const route = require(routeFile);
    const { NextRequest } = require(require.resolve('next/server', { paths: [WEB] }));
    const call = async (headers: Record<string, string>) => {
      const before = events.length;
      const res = await route.GET(new NextRequest('http://localhost/api/my-day/suggestions', { headers }));
      await tick();
      return { status: res.status, body: await res.json(), events: events.slice(before) };
    };
    return {
      plain: await call({ 'X-Aura-Expected-Account': 'user-b' }),
      marked: await call({ 'X-Aura-Expected-Account': 'user-b', 'X-Aura-Account-Transition': '1' }),
    };
  } finally {
    Module._load = origLoad;
  }
}

function writeVariant(rev: string, rel: string, out: string) {
  const src = execFileSync('git', ['show', `${rev}:${rel}`], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  fs.writeFileSync(out, src);
}

async function main() {
  const cur = await transportCases(path.join(WEB, 'lib', 'apiTransport'));
  check('T1 A -> UNKNOWN -> B: the read is sent once, stating B, and is MARKED as crossing a transition', cur.crossed.sent.length === 1 && cur.crossed.sent[0].account === 'B' && cur.crossed.sent[0].transition === '1' && cur.crossed.o.kind === 'response', cur.crossed);
  check('T1 A -> UNKNOWN -> A: the read is sent, NOT marked', cur.same.sent.length === 1 && cur.same.sent[0].account === 'A' && cur.same.sent[0].transition === null, cur.same);
  check('T1 a verified tab: the read is sent at once, NOT marked', cur.verified.sent.length === 1 && cur.verified.sent[0].transition === null, cur.verified);
  check('T1 first load (no account known before): the read is sent after verification, NOT marked', cur.firstLoad.sent.length === 1 && cur.firstLoad.sent[0].account === 'B' && cur.firstLoad.sent[0].transition === null, cur.firstLoad);
  check('T2 a write in the crossed position is still never sent (transition)', cur.write.sent.length === 0 && cur.write.o.kind === 'not_dispatched' && cur.write.o.reason === 'transition', cur.write);

  const routeFile = path.join(WEB, 'app', 'api', 'my-day', 'suggestions', 'route.ts');
  const r = await routeCases(routeFile);
  check('R1 an unmarked read records ONE DAY_BUILDER_SUGGESTIONS_VIEWED for the session account', r.plain.status === 200 && r.plain.events.length === 1 && r.plain.events[0].eventName === 'DAY_BUILDER_SUGGESTIONS_VIEWED' && r.plain.events[0].userId === 'user-b', r.plain);
  check('R1 a read marked as crossing a transition records NOTHING', r.marked.status === 200 && r.marked.events.length === 0, r.marked);
  check('R1 the response is the same either way (the verified account\'s suggestions)', JSON.stringify(r.plain.body.suggestions) === JSON.stringify(r.marked.body.suggestions) && r.marked.body.suggestions.length === 2);

  // N: the 39311 head f98cead0 had neither the mark nor the route check.
  const BASE = 'f98cead0';
  let haveHistory = true;
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: path.join(__dirname, '..') }); } catch { haveHistory = false; }
  if (!haveHistory) { console.log(`SKIP N (commit ${BASE} not available in this checkout)`); }
  else {
    const vt = path.join(WEB, 'lib', '__39312_ctl_apiTransport.ts');
    const vr = path.join(WEB, 'app', 'api', 'my-day', 'suggestions', '__39312_ctl_route.ts');
    try {
      writeVariant(BASE, 'apps/web/lib/apiTransport.ts', vt);
      writeVariant(BASE, 'apps/web/app/api/my-day/suggestions/route.ts', vr);
      const old = await transportCases(vt);
      check(`N the ${BASE} transport does NOT mark the crossed read (the control fails as expected)`, old.crossed.sent.length === 1 && old.crossed.sent[0].transition === null, old.crossed);
      const oldR = await routeCases(vr);
      check(`N the ${BASE} route records a "viewed" event for B even for the crossed read (the control fails as expected)`, oldR.marked.events.length === 1, oldR.marked);
    } finally {
      for (const f of [vt, vr]) { try { fs.unlinkSync(f); } catch { /* gone */ } }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); console.log('FAIL unexpected error'); process.exit(1); });
