/**
 * AURA-PALM-D6-I1-R4 (ticket 50382, Option R) -- the AUTHORITATIVE static import-isolation scanner.
 *
 * One syntax-aware scanner (TypeScript AST, the existing root dependency) for the approved F2 static import contract.
 * It is consumed by the privacy gate (test/palmG5I1PrivacyGate.test.ts), which runs in the required hosted CI job
 * "Palmistry upload pipeline tests (G5)". The package guards (G6 prototype/test/isolation.test.mjs, E1 test/guard.test.mjs
 * G2) stay byte-for-byte unchanged and zero-dependency; they are SUPPLEMENTARY textual tripwires, not authoritative.
 *
 * What it records, per file:
 *   - OCCURRENCES: module references. role 'executable' = a real import / export-from / import-equals / literal
 *     import() / require() in the file itself; role 'static-text' = the same forms found inside the DECODED value of a
 *     static string or template part, at any nesting depth (the decoded value is parsed again, recursively).
 *   - VIEWS for reference targets (names of the isolated engines): the raw text, the escape-decoded text (to a fixpoint)
 *     and every decoded static literal value at every depth.
 * Exceptions (APPROVED_EXCEPTIONS) are bound to ONE parsed node: file, syntactic role, node kind, source span and exact
 * bytes -- and the approved bytes must occur in the raw file exactly once, at that same node. A comment, string or
 * template can never satisfy an executable exception, and a raw copy elsewhere cannot satisfy a parsed one.
 *
 * Bounded and fail-closed: nesting depth, decode passes, literal count and file size (in bytes, checked before parsing)
 * are limited; reaching a limit, or a
 * file that does not parse cleanly, marks the scan INCOMPLETE, which every caller treats as a violation. Nothing is
 * evaluated: no concatenation, substitution or computed value is resolved. Not a general-purpose analyzer.
 */
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ts = require('typescript');

// Units: maxDepth = nesting LEVELS of static literals; maxDecodePasses = escape-decoding PASSES; maxLiteralsPerFile =
// static literal NODES (all depths); maxFileBytes = source BYTES (UTF-8 / on-disk), never JavaScript characters (R5, 50383).
export const LIMITS = Object.freeze({ maxDepth: 8, maxDecodePasses: 8, maxLiteralsPerFile: 50000, maxFileBytes: 4 * 1024 * 1024 });

export type Role = 'executable' | 'static-text';
export interface Occurrence {
  file: string;
  role: Role;
  nodeKind: string;
  /** Source span in the FILE: the node itself at depth 0; for nested text, the enclosing depth-0 literal. */
  start: number;
  end: number;
  spec: string;
  depth: number;
}
export interface FileScan {
  file: string;
  text: string;
  /** Source size in bytes (see sourceBytes). */
  bytes: number;
  occurrences: Occurrence[];
  /** Decoded static literal values, each with the span of its enclosing depth-0 literal. */
  literals: Array<{ start: number; end: number; depth: number; value: string }>;
  incomplete: string[];
  sf: any;
}

/** JavaScript escape decoding (\u, \u{}, \x, simple escapes, line continuations) -- identical semantics to G6's. */
const SIMPLE: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
export function decodeOnce(t: string): string {
  return t.replace(/\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g, (_m, cp, u4, x2, ch) => {
    if (cp) { const n = parseInt(cp, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
    if (u4) return String.fromCharCode(parseInt(u4, 16));
    if (x2) return String.fromCharCode(parseInt(x2, 16));
    if (ch === '\n' || ch === '\r\n' || ch === '\r' || ch === ' ' || ch === ' ') return '';
    return SIMPLE[ch] ?? ch;
  });
}
/** Decode repeatedly until nothing changes; null when the pass limit is reached first (caller fails closed). */
export function decodeFixpoint(t: string): string | null {
  let cur = t;
  for (let i = 0; i < LIMITS.maxDecodePasses; i++) { const next = decodeOnce(cur); if (next === cur) return cur; cur = next; }
  return decodeOnce(cur) === cur ? cur : null;
}

const scriptKind = (rel: string) => (/\.tsx$/.test(rel) ? ts.ScriptKind.TSX : /\.[cm]?ts$/.test(rel) ? ts.ScriptKind.TS : /\.jsx$/.test(rel) ? ts.ScriptKind.JSX : /\.json$/.test(rel) ? ts.ScriptKind.JSON : ts.ScriptKind.JS);
// R6 (50385): every in-scope JSON file is parsed STRICTLY (RFC 8259, JSON.parse). The one dialect in scope is the
// TypeScript configuration file (tsconfig*.json), whose only extension used here is comments: comments -- located by the
// TypeScript scanner, so never inside a string -- are blanked and the remainder must still parse strictly (trailing
// commas and every other malformation are rejected). Nothing is skipped; references are still scanned in full.
export const JSONC_COMMENTS_ONLY = /^tsconfig[\w.-]*\.json$/;
function blankComments(text: string): string {
  const sc = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  let out = '';
  for (let k = sc.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = sc.scan()) {
    const tok: string = sc.getTokenText();
    out += k === ts.SyntaxKind.SingleLineCommentTrivia || k === ts.SyntaxKind.MultiLineCommentTrivia ? tok.replace(/[^\n]/g, ' ') : tok;
  }
  return out;
}
/** null when the JSON source parses strictly; otherwise the parser's message. */
export function strictJsonProblem(rel: string, text: string): string | null {
  try { JSON.parse(JSONC_COMMENTS_ONLY.test(path.posix.basename(rel)) ? blankComments(text) : text); return null; } catch (e) { return String((e as Error).message); }
}
const isLit = (n: any) => !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
/** Static text-bearing nodes: string literals, no-substitution templates and the static parts of templates. */
const isStaticText = (n: any) => isLit(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n);
const QUOTE = /['"`]/;

const cache = new Map<string, FileScan>();
/** The size of a source in BYTES: its UTF-8 encoding, or the caller's actual source byte count if larger (a caller can
 *  never understate the size). */
export function sourceBytes(text: string, bytes?: number): number {
  return Math.max(bytes ?? 0, Buffer.byteLength(text, 'utf8'));
}
/** Scan one file (memoised per exact path, text and byte size; the result is shared and must be treated as read-only).
 *  `bytes` is the actual source byte count when the caller read the file from disk. */
export function scanFile(rel: string, text: string, bytes?: number): FileScan {
  const size = sourceBytes(text, bytes);
  const key = `${rel}\u0000${size}\u0000${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const scan: FileScan = { file: rel, text, bytes: size, occurrences: [], literals: [], incomplete: [], sf: null };
  // checked FIRST, in bytes: an oversized source is never parsed or decoded (fail closed)
  if (size > LIMITS.maxFileBytes) scan.incomplete.push(`file larger than ${LIMITS.maxFileBytes} bytes (${size} bytes)`);
  else scanText(scan, rel, text, 0, null);
  cache.set(key, scan);
  return scan;
}

function scanText(scan: FileScan, rel: string, text: string, depth: number, anchor: { start: number; end: number } | null): void {
  if (depth > LIMITS.maxDepth) { scan.incomplete.push(`static literal nesting deeper than ${LIMITS.maxDepth}`); return; }
  const kind = depth === 0 ? scriptKind(rel) : ts.ScriptKind.TS;
  if (depth === 0 && kind === ts.ScriptKind.JSON) {
    // strict JSON first (the byte limit was already enforced in scanFile): malformed JSON is never accepted
    const bad = strictJsonProblem(rel, text);
    if (bad !== null) { scan.incomplete.push(`malformed JSON: ${bad}`); return; }
  }
  const sf = kind === ts.ScriptKind.JSON ? ts.parseJsonText(rel, text) : ts.createSourceFile(depth === 0 ? rel || 'x.ts' : 'nested.ts', text, ts.ScriptTarget.Latest, true, kind);
  if (depth === 0) {
    scan.sf = sf;
    // a top-level file that does not parse cleanly cannot be assigned syntactic roles reliably: fail closed
    if ((sf.parseDiagnostics ?? []).length) scan.incomplete.push(`parse error: ${ts.flattenDiagnosticMessageText(sf.parseDiagnostics[0].messageText, ' ')}`);
  }
  const role: Role = depth === 0 ? 'executable' : 'static-text';
  const span = (n: any) => (anchor ?? { start: n.getStart(sf), end: n.end });
  const counted = new Map<string, number>();
  const record = (n: any, lit: any) => {
    const s = span(n);
    scan.occurrences.push({ file: rel, role, nodeKind: ts.SyntaxKind[n.kind], start: s.start, end: s.end, spec: lit.text, depth });
    counted.set(lit.text, (counted.get(lit.text) ?? 0) + 1);
  };
  const visit = (n: any) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && isLit(n.moduleSpecifier)) record(n, n.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && isLit(n.moduleReference.expression)) record(n, n.moduleReference.expression);
    else if (ts.isCallExpression(n) && n.arguments.length >= 1 && isLit(n.arguments[0]) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) record(n, n.arguments[0]);
    if (isStaticText(n)) {
      if (scan.literals.length >= LIMITS.maxLiteralsPerFile) { if (!scan.incomplete.includes('literal limit')) scan.incomplete.push('literal limit'); return; }
      const value: string = n.text;
      const a = anchor ?? { start: n.getStart(sf), end: n.end };
      scan.literals.push({ start: a.start, end: a.end, depth, value });
      // a decoded value that can itself hold a quoted specifier or a nested literal is parsed again (bounded by depth;
      // each level is strictly shorter than the text that contains it)
      if (QUOTE.test(value)) scanText(scan, rel, value, depth + 1, a);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (kind === ts.ScriptKind.JSON) return;
  // the TypeScript pre-processor's own import list, beyond what the AST pass found (never matches an exception)
  for (const f of ts.preProcessFile(text, true, true).importedFiles) {
    const left = counted.get(f.fileName) ?? 0;
    if (left > 0) counted.set(f.fileName, left - 1);
    else scan.occurrences.push({ file: rel, role, nodeKind: 'PreProcessedImport', start: anchor ? anchor.start : -1, end: anchor ? anchor.end : -1, spec: f.fileName, depth });
  }
}

// ------------------------------------------------------------------ exceptions bound to one parsed occurrence
export interface ApprovedException {
  id: string;
  file: string;
  role: 'executable' | 'assertion';
  nodeKind: 'ImportDeclaration' | 'StringLiteral';
  /** The exact source bytes of the node. */
  nodeBytes: string;
  /** The exact approved bytes as they must appear in the file, beginning at the anchor (the node, or its property). */
  anchorBytes: string;
  /** For an assertion: the property name whose initializer the literal must be. */
  property?: string;
}
export interface Binding { ok: boolean; reason: string; nodeStart: number; nodeEnd: number }
const count = (hay: string, needle: string) => { const at: number[] = []; for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) at.push(i); return at; };

/** Bind an exception to exactly one parsed node of the expected role and kind whose bytes and anchor match. */
export function bindException(scan: FileScan, ex: ApprovedException): Binding {
  const fail = (reason: string): Binding => ({ ok: false, reason: `${ex.id}: ${reason}`, nodeStart: -1, nodeEnd: -1 });
  if (scan.incomplete.length) return fail(`scan incomplete (${scan.incomplete.join('; ')})`);
  const sf = scan.sf;
  const found: Array<{ node: any; anchor: number }> = [];
  const visit = (n: any) => {
    if (ex.nodeKind === 'ImportDeclaration' && ts.isImportDeclaration(n) && n.getText(sf) === ex.nodeBytes) found.push({ node: n, anchor: n.getStart(sf) });
    if (ex.nodeKind === 'StringLiteral' && ts.isStringLiteral(n) && n.getText(sf) === ex.nodeBytes && n.parent && ts.isPropertyAssignment(n.parent) && n.parent.initializer === n
      && ts.isIdentifier(n.parent.name) && n.parent.name.text === ex.property && ts.isObjectLiteralExpression(n.parent.parent)) found.push({ node: n, anchor: n.parent.getStart(sf) });
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (found.length !== 1) return fail(`expected exactly one ${ex.role} ${ex.nodeKind} node with the approved bytes, found ${found.length}`);
  const { node, anchor } = found[0];
  const anchorAt = count(scan.text, ex.anchorBytes);
  if (anchorAt.length !== 1 || anchorAt[0] !== anchor) return fail(`the approved bytes occur ${anchorAt.length} time(s) in the raw file and must occur once, at the bound node (offset ${anchor})`);
  const nodeAt = count(scan.text, ex.nodeBytes);
  if (nodeAt.length !== 1 || nodeAt[0] !== node.getStart(sf)) return fail(`the node bytes occur ${nodeAt.length} time(s) in the raw file and must occur once, at the bound node`);
  return { ok: true, reason: '', nodeStart: node.getStart(sf), nodeEnd: node.end };
}
/** Occurrences after removing those of the bound node itself (executable: the node; assertion: text inside the literal). */
export function occurrencesExcept(scan: FileScan, b: Binding | null): Occurrence[] {
  if (!b || !b.ok) return scan.occurrences.slice();
  return scan.occurrences.filter((o) => !(o.start === b.nodeStart && o.end === b.nodeEnd) && !(o.start >= b.nodeStart && o.end <= b.nodeEnd && o.start >= 0));
}

// ------------------------------------------------------------------ reference targets (the combined G6 / E1 G2 scope)
export interface ReferenceTarget {
  id: string;
  pattern: RegExp;
  /** Repo-relative path prefixes exempt from this target (the package may name itself). */
  exemptPrefixes: string[];
  exemptFiles: string[];
  /** Which files the target applies to. */
  appliesTo: (rel: string) => boolean;
}
/** Views of a file's text with the given spans blanked (offsets preserved): raw, escape-decoded fixpoint, literals. */
export function referenceHits(scan: FileScan, target: ReferenceTarget, blanked: Array<[number, number]>): string[] {
  if (!target.appliesTo(scan.file) || target.exemptFiles.includes(scan.file) || target.exemptPrefixes.some((p) => scan.file.startsWith(p))) return [];
  if (scan.incomplete.length) return [`${scan.file}: scan incomplete (${scan.incomplete.join('; ')})`];
  let raw = scan.text;
  for (const [s, e] of blanked) raw = raw.slice(0, s) + ' '.repeat(e - s) + raw.slice(e);
  const re = new RegExp(target.pattern.source, target.pattern.flags.replace('g', ''));
  const hits: string[] = [];
  if (re.test(raw)) hits.push(`${scan.file}: ${target.id} in raw text`);
  const decoded = decodeFixpoint(raw);
  if (decoded === null) hits.push(`${scan.file}: ${target.id}: escape decoding did not converge within ${LIMITS.maxDecodePasses} passes (fail closed)`);
  else if (re.test(decoded)) hits.push(`${scan.file}: ${target.id} in escape-decoded text`);
  for (const l of scan.literals) if (!blanked.some(([s, e]) => l.start >= s && l.end <= e) && re.test(l.value)) { hits.push(`${scan.file}: ${target.id} in a static literal (depth ${l.depth})`); break; }
  return [...new Set(hits)];
}

/** The file universe of the authoritative scanner: apps/ and packages/, every text source and JSON file. */
export const UNIVERSE_DIRS = ['apps', 'packages'];
export const UNIVERSE_SKIP = ['node_modules', '.next', '.git'];
export const UNIVERSE_EXT = /\.(m?[jt]sx?|c?js|json)$/;
export const MANIFEST_NAME = /^(package\.json|tsconfig[\w.-]*\.json|next\.config\.[cm]?js)$/;
export const toRel = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join('/');
