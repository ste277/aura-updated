/**
 * AURA-AUTH 39312 (A3; from the 39311 round-4 independent probe) -- the A -> UNKNOWN -> B hold applies to every WRITE,
 * however its method is given, and ambiguous methods fail closed. Real store + transport.
 * For each request shape: A verified -> invalidate (UNKNOWN) -> dispatch (held) -> the check verifies B.
 *   writes (any method other than GET/HEAD/OPTIONS, however it is given)  expect: NOT sent ('transition')
 *   reads  (GET/HEAD/OPTIONS, default method)                             expect: sent once, stating B (the B3 contract)
 * Controls: the same shapes with the check verifying A again (sent once stating A), and a verified tab (sent at once).
 * Also records the method actually seen by fetch (what the network would carry) next to the transport's classification.
 */
const path = require('path');
const WEB = path.join(__dirname, '..', 'apps', 'web');
const { SessionStore } = require(path.join(WEB, 'lib', 'sessionStore'));
const { createTransport } = require(path.join(WEB, 'lib', 'apiTransport'));
const tick = () => new Promise((r) => setTimeout(r, 15));
const U = 'http://localhost/api/groups';
type Shape = { id: string; write: boolean; failClosed?: boolean; make: () => [any, any] };
const shapes: Shape[] = [
  { id: 'init POST', write: true, make: () => [U, { method: 'POST' }] },
  { id: 'init post (lowercase)', write: true, make: () => [U, { method: 'post' }] },
  { id: 'init Patch (mixed case)', write: true, make: () => [U, { method: 'Patch' }] },
  { id: 'init patch (lowercase, not normalised by fetch)', write: true, make: () => [U, { method: 'patch' }] },
  { id: 'init PUT', write: true, make: () => [U, { method: 'PUT' }] },
  { id: 'init delete', write: true, make: () => [U, { method: 'delete' }] },
  { id: 'custom method PROPFIND', write: true, make: () => [U, { method: 'PROPFIND' }] },
  { id: 'Request(POST), no init', write: true, make: () => [new Request(U, { method: 'POST', body: '{}' }), undefined] },
  { id: 'Request(delete lowercase), no init', write: true, make: () => [new Request(U, { method: 'delete' }), undefined] },
  { id: 'Request(PATCH), init {} (no method)', write: true, make: () => [new Request(U, { method: 'PATCH', body: '{}' }), {}] },
  { id: 'Request(PUT), init {method: undefined}', write: true, make: () => [new Request(U, { method: 'PUT', body: '{}' }), { method: undefined }] },
  { id: 'Request(GET), init POST (init wins)', write: true, make: () => [new Request(U), { method: 'POST', body: '{}' }] },
  { id: 'URL object + init POST', write: true, make: () => [new URL(U), { method: 'POST' }] },
  // 39312: ambiguous methods. fetch sends null as the custom method "null" (a write); anything that is not a string
  // fails closed (held as a write even where fetch would happen to send a GET).
  { id: 'init {method: null} (fetch sends "null")', write: true, make: () => [U, { method: null }] },
  { id: 'Request(GET), init {method: null}', write: true, make: () => [new Request(U), { method: null }] },
  { id: 'init {method: 1} (non-string)', write: true, failClosed: true, make: () => [U, { method: 1 }] },
  { id: 'init method object stringifying to GET (non-string)', write: true, failClosed: true, make: () => [U, { method: { toString: () => 'GET' } }] },
  { id: 'no init (default GET)', write: false, make: () => [U, undefined] },
  { id: 'init {} (default GET)', write: false, make: () => [U, {}] },
  { id: 'init get (lowercase)', write: false, make: () => [U, { method: 'get' }] },
  { id: 'init HEAD', write: false, make: () => [U, { method: 'HEAD' }] },
  { id: 'init options', write: false, make: () => [U, { method: 'options' }] },
  { id: 'Request(GET)', write: false, make: () => [new Request(U), undefined] },
  { id: 'URL object, no init', write: false, make: () => [new URL(U), undefined] },
];
function rig() {
  const store = new SessionStore();
  const sent: Array<{ account: string | null; method: string }> = [];
  const t = createTransport(store, async (input: any, init: any) => {
    const r = new Request(input, init); // the request fetch would actually send
    sent.push({ account: new Headers(init?.headers).get('X-Aura-Expected-Account'), method: r.method });
    return new Response('{}', { status: 200 });
  });
  const verify = (account: string) => { const tk = store.beginVerification(); store.completeVerification(tk, 'signed_in', { account, ref: 'ref-' + account }); };
  return { store, sent, t, verify };
}
let failed = 0, passed = 0;
const check = (id: string, ok: boolean, d: unknown) => { if (!ok) failed++; else passed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${id} -- ${JSON.stringify(d)}`); };
(async () => {
  for (const s of shapes) {
    // T: A -> UNKNOWN -> held -> B
    { const r = rig(); r.verify('A'); r.store.invalidate(); const [i, n] = s.make(); const p = new Promise<any>((res) => r.t.dispatch(i, n, res)); await tick(); const before = r.sent.length; r.verify('B'); const o = await p; await tick();
      const ok = s.write ? (before === 0 && r.sent.length === 0 && o.kind === 'not_dispatched' && o.reason === 'transition')
                         : (before === 0 && r.sent.length === 1 && r.sent[0].account === 'B' && o.kind === 'response');
      check(`T ${s.write ? 'WRITE' : 'READ '} ${s.id}: A -> UNKNOWN -> B ${s.write ? 'not sent (transition)' : 'held, then sent once stating B'}`, ok, { before, sent: r.sent, o: o.kind, reason: o.reason ?? null }); }
    // S: A -> UNKNOWN -> held -> A
    { const r = rig(); r.verify('A'); r.store.invalidate(); const [i, n] = s.make(); const p = new Promise<any>((res) => r.t.dispatch(i, n, res)); await tick(); const before = r.sent.length; r.verify('A'); const o = await p; await tick();
      check(`S ${s.id}: A -> UNKNOWN -> A held, then sent once stating A`, before === 0 && r.sent.length === 1 && r.sent[0].account === 'A' && o.kind === 'response', { before, sent: r.sent, o: o.kind }); }
  }
  // the transport's classification vs. the method the network carries, for every shape (a write the transport calls a read would be the hole)
  const mismatch = shapes.filter((s) => !s.failClosed).filter((s) => { const [i, n] = s.make(); const m = new Request(i, n).method.toUpperCase(); return (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') !== s.write; }).map((s) => s.id);
  check('M every shape\'s expected class equals the class of the method fetch actually sends', mismatch.length === 0, mismatch);
  // the exported classifier, directly
  const { isWriteRequest } = require(path.join(WEB, 'lib', 'apiTransport'));
  check('C isWriteRequest: null / non-string methods are writes; GET/HEAD/OPTIONS in any case are reads', isWriteRequest(U, { method: null }) && isWriteRequest(U, { method: 7 }) && !isWriteRequest(U, { method: 'get' }) && !isWriteRequest(U, { method: 'Head' }) && !isWriteRequest(U, undefined) && !isWriteRequest(new URL(U), undefined) && isWriteRequest(new Request(U, { method: 'DELETE' }), undefined), null);
  // N (39312): on the 39311 head f98cead0 the classifier read {method: null} as a GET -- that write was sent under B.
  const { execFileSync } = require('child_process');
  const fs = require('fs');
  const BASE = 'f98cead0';
  let have = true;
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: path.join(__dirname, '..') }); } catch { have = false; }
  if (!have) console.log(`SKIP N (commit ${BASE} not available in this checkout)`);
  else {
    const vt = path.join(WEB, 'lib', '__39312_ctl_methodhold_apiTransport.ts');
    try {
      fs.writeFileSync(vt, execFileSync('git', ['show', `${BASE}:apps/web/lib/apiTransport.ts`], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }));
      const old = require(vt);
      const store = new SessionStore();
      const sent: string[] = [];
      const t = old.createTransport(store, async (input: any, init: any) => { sent.push(new Request(input, init).method); return new Response('{}'); });
      const verify = (account: string) => { const tk = store.beginVerification(); store.completeVerification(tk, 'signed_in', { account, ref: 'ref-' + account }); };
      verify('A'); store.invalidate();
      const p = new Promise<any>((res) => t.dispatch(U, { method: null }, res));
      await tick(); verify('B'); await p; await tick();
      check(`N negative control: the ${BASE} transport SENDS the {method: null} write under B (the defect this test catches)`, sent.length === 1 && sent[0] === 'null', sent);
    } finally { try { fs.unlinkSync(vt); } catch { /* gone */ } }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
