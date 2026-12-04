/** Read-only reproduction of the Plan write-outcome classification (no code changed). */
import { classifyFetchWrite } from '../apps/web/lib/sessionOperation';
import { createPlanExecutor } from '../apps/web/lib/homeCompletion';
const r = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => body }) as unknown as Response;
async function main() {
  const rows: string[] = [];
  for (const [label, res] of [
    ['JSON 502 gateway', r(502, { error: 'Gateway lost the upstream response.' })],
    ['JSON 504 gateway', r(504, { error: 'Timeout.' })],
    ['JSON 500 route failure', r(500, { error: 'Could not skip plan.' })],
    ['2xx malformed plan row', r(200, { plan: { id: 5, status: null } })],
  ] as Array<[string, Response]>) {
    const o = await classifyFetchWrite((async () => res) as unknown as typeof fetch, '/api/plans/p1/log', { method: 'POST' });
    const home = await createPlanExecutor((async () => res) as unknown as typeof fetch).complete('p1');
    rows.push(`${label}: classifyFetchWrite=${o.kind} homeExecutor.complete=${home}`);
  }
  console.log(rows.join('\n'));
}
main();
