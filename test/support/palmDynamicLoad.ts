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
 * A file that does not parse cleanly yields a 'parse-error' site (fail closed).
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ts = require('typescript');

export type DynamicKind = 'import-computed' | 'require-computed' | 'require-value' | 'create-require' | 'worker' | 'eval' | 'import-meta' | 'import-any' | 'require-any' | 'parse-error';
export interface DynamicSite { kind: DynamicKind; text: string }

const isLit = (n: any) => !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
function kindFor(rel: string): any {
  if (/\.tsx$/.test(rel)) return ts.ScriptKind.TSX;
  if (/\.[cm]?ts$/.test(rel)) return ts.ScriptKind.TS;
  if (/\.jsx$/.test(rel)) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

/** Every dynamic-loading site in one source file (JSON files have none). */
export function dynamicSites(rel: string, text: string): DynamicSite[] {
  if (/\.json$/.test(rel)) return [];
  const sf = ts.createSourceFile(rel || 'x.ts', text, ts.ScriptTarget.Latest, true, kindFor(rel));
  const out: DynamicSite[] = [];
  if ((sf.parseDiagnostics ?? []).length) out.push({ kind: 'parse-error', text: ts.flattenDiagnosticMessageText(sf.parseDiagnostics[0].messageText, ' ') });
  const add = (kind: DynamicKind, n: any) => out.push({ kind, text: n.getText(sf) });
  const visit = (n: any) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) { add('import-any', n); if (!isLit(n.arguments[0])) add('import-computed', n); }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require') { add('require-any', n); if (!isLit(n.arguments[0])) add('require-computed', n); }
    if (ts.isIdentifier(n) && n.text === 'require') {
      const p = n.parent;
      const isCallee = p && ts.isCallExpression(p) && p.expression === n;
      const isMemberName = p && ts.isPropertyAccessExpression(p) && p.name === n; // `x.require` names a property, not the binding
      // `require.main === module` (the CommonJS entry-point idiom) reads a property and loads nothing; every other
      // member use (require.call, require.apply, require.resolve, require.cache, ...) is still a require-value site
      const isMainCheck = p && ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === 'main';
      const isPropKey = p && (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name === n;
      if (!isCallee && !isMemberName && !isPropKey && !isMainCheck) add('require-value', n);
    }
    if (ts.isIdentifier(n) && n.text === 'createRequire') add('create-require', n);
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === 'Worker' || n.expression.text === 'SharedWorker')) add('worker', n);
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'eval') add('eval', n);
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && ts.isIdentifier(n.expression) && n.expression.text === 'Function') add('eval', n);
    if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) add('import-meta', n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Kinds refused everywhere in apps/ and packages/ outside E1 (unless bound to an approved legacy site). */
export const COMPUTED_KINDS: readonly DynamicKind[] = ['import-computed', 'require-computed', 'require-value', 'create-require', 'worker', 'eval', 'parse-error'];
/** Kinds additionally refused in the V1R engine source (v1r/src): no dynamic loading of any kind, no import.meta. */
export const V1R_SRC_KINDS: readonly DynamicKind[] = [...COMPUTED_KINDS, 'import-any', 'require-any', 'import-meta'];
