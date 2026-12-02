/**
 * AURA-AUTH-SESSION-01-I2 -- client session outcomes (lib/sessionClient.ts). No network.
 *   npx ts-node test/authSessionClient.test.ts
 * 503 / non-2xx / offline is "unknown" (never signed out, N7).
 * 39312: the earlier one-automatic-retry sign-out helper (signOutDurably) had no caller and was removed; the app signs
 * out only through lib/signOut.ts performSignOut (one attempt, no automatic retry), covered by the I2-R6/I2-R8 suites.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fetchSessionBootstrap, SIGN_OUT_FAILED_MESSAGE } from '../apps/web/lib/sessionClient';
import * as sessionClient from '../apps/web/lib/sessionClient';

let passes = 0;
let failures = 0;
const check = (label: string, ok: boolean) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`);
  if (ok) passes++;
  else failures++;
};
const reply = (status: number, body?: unknown, badJson = false) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => { if (badJson) throw new SyntaxError('x'); return body; } });
const seq = (...rs: Array<() => Promise<any>>) => { let i = 0; const calls: string[] = []; const f = async (input: string, init?: { method?: string }) => { calls.push(`${init?.method ?? 'GET'} ${input}`); const r = rs[Math.min(i++, rs.length - 1)]; return r(); }; return Object.assign(f, { calls }); };
const offline = async () => { throw new TypeError('Failed to fetch'); };

(async () => {
  check('B1 200 with a user -> signed_in', (await fetchSessionBootstrap(seq(reply(200, { user: { id: 'u' } })))).kind === 'signed_in');
  check('B2 200 { user: null } -> signed_out (the only signed-out outcome)', (await fetchSessionBootstrap(seq(reply(200, { user: null })))).kind === 'signed_out');
  check('B3 503 -> unknown (never signed out)', (await fetchSessionBootstrap(seq(reply(503, { error: 'x' })))).kind === 'unknown');
  check('B4 500 -> unknown', (await fetchSessionBootstrap(seq(reply(500)))).kind === 'unknown');
  check('B5 offline -> unknown (N7)', (await fetchSessionBootstrap(seq(offline))).kind === 'unknown');
  check('B6 unparseable 200 -> unknown', (await fetchSessionBootstrap(seq(reply(200, undefined, true)))).kind === 'unknown');
  check('O1 (39312) the removed retrying sign-out helper stays removed (no export, no source reference in the app)', !('signOutDurably' in sessionClient) && !('SIGN_OUT_RETRY_DELAY_MS' in sessionClient) && !fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'lib', 'sessionClient.ts'), 'utf8').match(/function signOutDurably|SIGN_OUT_RETRY_DELAY_MS/));
  check('O6 the failure message is the approved D8 text', SIGN_OUT_FAILED_MESSAGE === "Couldn't sign out. Try again.");
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
})();
