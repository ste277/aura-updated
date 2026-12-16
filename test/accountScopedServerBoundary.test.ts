/**
 * AURA-ACCOUNT-01 B6 -- static guard: no Server Component passes a function child to AccountScoped.
 *
 * `<AccountScoped verified>{(account) => ...}</AccountScoped>` takes a render function. A function cannot cross the
 * React Server Components boundary: a page that renders it from a Server Component builds fine and then answers
 * HTTP 500 at request time in a production build (B6, /account/delete). Every file under apps/web/app that renders
 * a function child of AccountScoped must therefore be a Client Component ('use client'). SCOPE: this guard only
 * detects a literal inline function child of AccountScoped in files under apps/web/app (not a render function held
 * in a variable, passed as a prop, or any other function prop to any other client component). The general
 * protection is the production-build request check, scripts/check-standalone-pages.js.
 */
import * as fs from 'fs';
import * as path from 'path';

const APP = path.join(__dirname, '..', 'apps', 'web', 'app');
let passes = 0;
let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note) : ''}`);
  if (ok) passes++;
  else failures++;
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
}
const isClient = (src: string) => /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(src);
// A function child: `<AccountScoped ...>{(x) =>` or `{function`, possibly across lines.
const FUNCTION_CHILD = /<AccountScoped\b[^>]*>\s*\{\s*(?:\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function\b)/;

const files = walk(APP);
const users = files.filter((f) => FUNCTION_CHILD.test(fs.readFileSync(f, 'utf8')));
const serverUsers = users.filter((f) => !isClient(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(APP, f));
check(`every file under apps/web/app that passes a function child to AccountScoped is a Client Component (${users.length} files)`, users.length >= 5 && serverUsers.length === 0, serverUsers);
check('the /account/delete page renders the client AccountDeleteScreen (no render prop in the Server Component)', !FUNCTION_CHILD.test(fs.readFileSync(path.join(APP, 'account', 'delete', 'page.tsx'), 'utf8')) && isClient(fs.readFileSync(path.join(APP, 'account', 'delete', 'AccountDeleteScreen.tsx'), 'utf8')));
// Negative controls: the detector flags the B6 shape and accepts the client shape.
check('negative control: a Server Component with a function child is detected', FUNCTION_CHILD.test(`export default function P() { return <AccountScoped verified>{(account) => <X a={account} />}</AccountScoped>; }`) && !isClient(`import { AccountScoped } from 'x';\nexport default function P() {}`));
check('control: a client file with a leading comment is recognised as a Client Component', isClient(`// header\n'use client';\nexport function S() {}`));

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
