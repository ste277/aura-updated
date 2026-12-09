/**
 * AURA-PALM-V1R-I1 (review finding P1-1) -- authoritative detector for COMPUTED module loading, consumed by the
 * privacy gate (B2g). The import-isolation scanner (palmImportIsolation.ts) records literal specifiers only, so a
 * specifier computed at run time (`import(dir + 'x')`, an aliased or created `require`, `new URL(..., import.meta.url)`,
 * a worker, eval / Function) would bypass every literal-specifier check. This module finds those SITES in the
 * TypeScript AST, so the gate can refuse them outright (no evaluation is attempted).
 *
 * Kinds:
 *   import-computed   import(<anything but a string literal / no-substitution template>)
 *   require-computed  require(<anything but a literal>)
 *   require-value     the identifier `require` used other than as the callee of a call (aliasing, passing, binding)
 *   create-require    any `createRequire` identifier
 *   worker            new Worker(...) / new SharedWorker(...)
 *   eval              eval(...), Function(...), new Function(...)
 *   import-meta       import.meta (reported; the gate forbids it only in the V1R engine source)
 *   import-any        any import(...) call (reported; forbidden only in the V1R engine source)
 *   require-any       any require(...) call (reported; forbidden only in the V1R engine source)
 *   eval-name         the identifier eval or Function in ANY value position (indirect `(0, eval)(...)`, aliases)
 *   constructor-access `.constructor` / `['constructor']` (reaches the Function constructor from any function value)
 *   global-object     globalThis / window / self / global (computed access to eval, require, Worker, ...)
 * (the last three are forbidden only in the V1R engine source; elsewhere eval/Function/Worker/require are matched in
 *  every call or construction position, including member access and parentheses -- review 446 N-1/N-2)
 * A file that does not parse cleanly yields a 'parse-error' site (fail closed).
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ts = require('typescript');

export type DynamicKind = 'import-computed' | 'require-computed' | 'require-value' | 'create-require' | 'worker' | 'eval' | 'import-meta' | 'import-any' | 'require-any' | 'parse-error' | 'eval-name' | 'constructor-access' | 'global-object';
export interface DynamicSite { kind: DynamicKind; text: string }

const isLit = (n: any) => !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
function kindFor(rel: string): any {
  if (/\.tsx$/.test(rel)) return ts.ScriptKind.TSX;
  if (/\.[cm]?ts$/.test(rel)) return ts.ScriptKind.TS;
  if (/\.jsx$/.test(rel)) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

/** Memoised per exact path and text (the gate evaluates many in-memory trees that share most files; results are
 *  read-only). Pure function of (rel, text), so caching cannot change any verdict. */
const siteCache = new Map<string, DynamicSite[]>();
/** Every dynamic-loading site in one source file (JSON files have none). */
export function dynamicSites(rel: string, text: string): DynamicSite[] {
  const key = `${rel}\u0000${text}`;
  const hit = siteCache.get(key);
  if (hit) return hit;
  const sites = computeSites(rel, text);
  siteCache.set(key, sites);
  return sites;
}
function computeSites(rel: string, text: string): DynamicSite[] {
  if (/\.json$/.test(rel)) return [];
  const sf = ts.createSourceFile(rel || 'x.ts', text, ts.ScriptTarget.Latest, true, kindFor(rel));
  const out: DynamicSite[] = [];
  if ((sf.parseDiagnostics ?? []).length) out.push({ kind: 'parse-error', text: ts.flattenDiagnosticMessageText(sf.parseDiagnostics[0].messageText, ' ') });
  const add = (kind: DynamicKind, n: any) => out.push({ kind, text: n.getText(sf) });
  const unwrap = (e: any): any => { while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || (ts.isTypeAssertionExpression && ts.isTypeAssertionExpression(e)))) e = e.expression; return e; };
  /** The name a callee/constructee refers to: an identifier, or the last name of a member access (x.y / x['y']). */
  const calleeName = (e: any): string | null => {
    e = unwrap(e);
    if (!e) return null;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    if (ts.isElementAccessExpression(e) && isLit(e.argumentExpression)) return e.argumentExpression.text;
    return null;
  };
  const inTypePosition = (n: any) => { for (let p = n.parent; p; p = p.parent) { if (ts.isTypeNode(p) || ts.isHeritageClause(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p)) return true; if (ts.isExpression(p) || ts.isStatement(p)) return false; } return false; };
  const visit = (n: any) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) { add('import-any', n); if (!isLit(n.arguments[0])) add('import-computed', n); }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require') { add('require-any', n); if (!isLit(n.arguments[0])) add('require-computed', n); }
    if (ts.isIdentifier(n) && n.text === 'require' && !inTypePosition(n)) {
      const p = n.parent;
      const isCallee = p && ts.isCallExpression(p) && p.expression === n;
      const isPropKey = p && (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p)) && p.name === n;
      // `require.main === module` (the CommonJS entry-point idiom) reads a property and loads nothing
      const isMainCheck = p && ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === 'main';
      // review 446 N-2: `module.require`, `x.require(...)`, `process.mainModule.require` ARE require-value sites
      if (!isCallee && !isPropKey && !isMainCheck) add('require-value', n);
    }
    if (ts.isElementAccessExpression(n) && isLit(n.argumentExpression) && n.argumentExpression.text === 'require') add('require-value', n);
    if (ts.isIdentifier(n) && n.text === 'mainModule') add('require-value', n);
    if (ts.isIdentifier(n) && n.text === 'createRequire') add('create-require', n);
    if (ts.isNewExpression(n) && /^(Worker|SharedWorker)$/.test(calleeName(n.expression) ?? '')) add('worker', n);
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && /^(eval|Function)$/.test(calleeName(n.expression) ?? '')) add('eval', n);
    // an immediately-invoked `.constructor(...)` builds a function from a string (Function constructor)
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && calleeName(n.expression) === 'constructor') add('eval', n);
    // review 446 S-2: a call or construction through a COMPUTED key (x[a + b](...)) can reach the Function constructor
    // without naming it; none exists in the real tree, so every such site is refused (literal keys stay allowed)
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && (() => { const e = unwrap(n.expression); return e && ts.isElementAccessExpression(e) && !(isLit(e.argumentExpression) || ts.isNumericLiteral(e.argumentExpression)); })()) add('eval', n);
    // review 446 R9: a timer given code as a string evaluates it in browsers
    if (ts.isCallExpression(n) && /^(setTimeout|setInterval)$/.test(calleeName(n.expression) ?? '') && n.arguments[0] && !(ts.isArrowFunction(unwrap(n.arguments[0])) || ts.isFunctionExpression(unwrap(n.arguments[0])) || ts.isIdentifier(unwrap(n.arguments[0])) || ts.isPropertyAccessExpression(unwrap(n.arguments[0])))) add('eval', n);
    if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) add('import-meta', n);
    if (ts.isIdentifier(n) && (n.text === 'eval' || n.text === 'Function') && !inTypePosition(n)) add('eval-name', n);
    if ((ts.isPropertyAccessExpression(n) && n.name.text === 'constructor') || (ts.isElementAccessExpression(n) && isLit(n.argumentExpression) && n.argumentExpression.text === 'constructor')) add('constructor-access', n);
    if (ts.isIdentifier(n) && /^(globalThis|window|self|global)$/.test(n.text) && !inTypePosition(n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) add('global-object', n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Kinds refused everywhere in apps/ and packages/ outside E1 (unless bound to an approved legacy site). */
export const COMPUTED_KINDS: readonly DynamicKind[] = ['import-computed', 'require-computed', 'require-value', 'create-require', 'worker', 'eval', 'parse-error'];
/** Kinds additionally refused in the V1R engine source (v1r/src): no dynamic loading of any kind, no import.meta. */
export const V1R_SRC_KINDS: readonly DynamicKind[] = [...COMPUTED_KINDS, 'import-any', 'require-any', 'import-meta', 'eval-name', 'constructor-access', 'global-object'];
