/**
 * AURA-AUTH-SESSION-01-I2-R5 (39269) F2 -- a COMMIT acknowledgement received
 * AFTER the absolute monotonic deadline must not authorize session release,
 * even when the ordinary deadline timer has not run yet (a stalled event loop
 * runs timer callbacks late). Real PostgreSQL; a controlled clock whose timers
 * never fire and whose time jumps past the deadline exactly when the COMMIT
 * reply arrives -- the state a delayed timer produces.
 *
 *   Y1  commitAuthSessionTransaction: late acknowledgement -> 'ambiguous'
 *       ('deadline'), no CommitAuthorization, raw id destroyed (the row DID
 *       commit: the acknowledgement was real, only late).
 *   Y2  createSignInSession (the sign-in path): late acknowledgement -> no
 *       session issued ('unavailable'), the connection is DISCARDED.
 *   Y3  controls: the same paths inside the deadline still commit, release
 *       once, and issue; the authorization stays single-use.
 *
 *   DATABASE_URL=... npx ts-node test/authSessionI2R5Db.test.ts
 */
import { Pool } from 'pg';
// Test-only wrappers are typed loosely: the repository has two @types/pg copies (root / apps/web).
type AnyClient = any; // eslint-disable-line @typescript-eslint/no-explicit-any
import { createSessionPool, type SessionClock } from '../apps/web/lib/authSessionDb';
import { commitAuthSessionTransaction, createAuthSessionInTransaction, releaseCommittedAuthSession } from '../apps/web/lib/authSessionStore';
import { closeSessionPool, createSignInSession, setSessionPoolForTesting } from '../apps/web/lib/session';
import { upsertUserByEmail } from '../apps/web/lib/db';

const URL_ = process.env.DATABASE_URL!;
if (!URL_ || !['127.0.0.1', 'localhost', '::1'].includes(new URL(URL_).hostname)) {
  console.error('Refusing: DATABASE_URL must be a disposable loopback database.');
  process.exit(2);
}
Object.assign(process.env, { NODE_ENV: 'development' });

let passes = 0;
let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 400) : ''}`);
  if (ok) passes++;
  else failures++;
}

/** A clock whose timers NEVER fire on their own; `jump` advances its time. */
class PendingTimerClock implements SessionClock {
  private t = 1_000_000;
  pendingTimers = 0;
  now() {
    return this.t;
  }
  setTimer() {
    this.pendingTimers++;
    return Symbol('never-fires');
  }
  clearTimer() {
    /* nothing ever fires */
  }
  jump(ms: number) {
    this.t += ms;
  }
}

const COMMIT_MARK = '$auth_session_commit$';

/** Wraps a client so that, when the COMMIT reply arrives, the clock is first moved by `lateByMs`. */
function lateAck(client: AnyClient, clock: PendingTimerClock, lateByMs: number): AnyClient {
  return new Proxy(client, {
    get(target: AnyClient, prop, recv) {
      if (prop === 'query') {
        return (text: unknown, ...rest: unknown[]) => {
          const r = (target.query as (...a: unknown[]) => Promise<unknown>)(text, ...rest);
          if (typeof text === 'string' && text.includes(COMMIT_MARK) && lateByMs > 0) {
            return r.then((v) => {
              clock.jump(lateByMs);
              return v;
            });
          }
          return r;
        };
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

async function main() {
  const admin = new Pool({ connectionString: URL_, max: 2 });
  const pool: AnyClient = createSessionPool(URL_);
  const user = await upsertUserByEmail({ email: `r5-f2-${Date.now()}@example.test`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  const rowCount = async (idHash: string) => Number((await admin.query(`SELECT count(*)::int AS n FROM "AuthSession" WHERE "idHash" = $1`, [idHash])).rows[0].n);
  const userRows = async () => Number((await admin.query(`SELECT count(*)::int AS n FROM "AuthSession" WHERE "userId" = $1`, [user.id])).rows[0].n);

  // ---- Y1 the store primitive ------------------------------------------------------------------
  for (const late of [2500, 0]) {
    const clock = new PendingTimerClock();
    const raw = await pool.connect();
    const client = lateAck(raw, clock, late);
    await client.query('BEGIN');
    const provisional = await createAuthSessionInTransaction(client, user.id);
    const deadlineAt = clock.now() + 2000;
    const decision = await commitAuthSessionTransaction(client, provisional, { clock, deadlineAt });
    const committedRows = await rowCount(provisional.idHash);
    if (late) {
      check('Y1 setup: the ordinary deadline timer was armed and never ran (pending)', clock.pendingTimers >= 1);
      check('Y1 setup: PostgreSQL really acknowledged the COMMIT (the row committed) -- only the acknowledgement was late', committedRows === 1, committedRows);
      check("Y1 a COMMIT acknowledgement received after the absolute deadline is 'ambiguous' ('deadline'), not 'committed'", decision.outcome === 'ambiguous' && (decision as { reason?: string }).reason === 'deadline', decision);
      check('Y1 no CommitAuthorization exists for the late acknowledgement', !('authorization' in decision));
      raw.release(new Error('discard after ambiguous'));
    } else {
      check('Y3 control: the same COMMIT inside the deadline is committed with an authorization', decision.outcome === 'committed', decision);
      raw.release();
      if (decision.outcome === 'committed') {
        const s = await releaseCommittedAuthSession(pool, decision.authorization, { clock, deadlineAt });
        check('Y3 control: the in-budget authorization releases the session once', s !== null && s.idHash === provisional.idHash);
        let second = 'no error';
        try {
          await releaseCommittedAuthSession(pool, decision.authorization, { clock, deadlineAt });
        } catch (err) {
          second = (err as Error).name;
        }
        check('Y3 control: the authorization stays single-use (a second release is refused)', second === 'TypeError', second);
      }
    }
  }

  // ---- Y2 the sign-in path (createSignInSession) -----------------------------------------------
  for (const late of [2500, 0]) {
    const clock = new PendingTimerClock();
    const discards: Array<Error | undefined> = [];
    const wrapped = new Proxy(pool, {
      get(target: AnyClient, prop, recv) {
        if (prop === 'connect') {
          return async () => {
            const raw = await target.connect();
            const origRelease = raw.release.bind(raw);
            raw.release = (e?: Error | boolean) => {
              discards.push(e instanceof Error ? e : undefined);
              return origRelease(e as Error);
            };
            return lateAck(raw, clock, late);
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    setSessionPoolForTesting(wrapped);
    const before = await userRows();
    const result = await createSignInSession(user.id, async () => true, clock);
    setSessionPoolForTesting(null);
    const after = await userRows();
    if (late) {
      check('Y2 sign-in with a late COMMIT acknowledgement issues NO session (no cookie can be set)', result.kind === 'unavailable', result.kind);
      check('Y2 the affected connection is DISCARDED (released with an error), not returned to the pool', discards.length >= 1 && discards[0] instanceof Error, discards.map((d) => (d ? 'discard' : 'release')));
      check('Y2 setup: the row did commit (acknowledgement real but late) -- it is never handed out', after === before + 1, { before, after });
    } else {
      check('Y3 control: the same sign-in inside the deadline issues a session', result.kind === 'issued', result.kind);
      check('Y3 control: the in-budget connection goes back to the pool (not discarded)', discards.length >= 1 && discards.every((d) => d === undefined), discards.map((d) => (d ? 'discard' : 'release')));
    }
  }

  await pool.end();
  await admin.end();
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(async () => {
    await closeSessionPool().catch(() => undefined);
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures === 0 ? 0 : 1);
  });
