#!/usr/bin/env node
/**
 * AURA-MG-01-I1-R2 (63006) -- generates the Unicode DEFAULT SIMPLE CASE
 * FOLDING table used by public.people_group_name_key(text) in migration
 * 0059_people_groups, from the pinned prisma/unicode/CaseFolding-15.0.0.txt.
 *
 * Only status C (common) and S (simple) mappings are used; F (full) and T
 * (Turkic) are excluded. Each C/S line maps ONE code point to ONE code point,
 * which is exactly what PostgreSQL's translate(text, from, to) does, position
 * by position. Output is ordered by source code point, so it is
 * deterministic.
 *
 *   node apps/web/scripts/generate-people-group-name-fold.js [--json]
 *
 * Prints the two SQL string literals (from, to), or a JSON array of
 * [source, target] code points with --json.
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../prisma/unicode/CaseFolding-15.0.0.txt');

function simpleCaseFoldMappings(text = fs.readFileSync(FILE, 'utf8')) {
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [code, status, mapping] = line.split(';').map((s) => s.trim());
    if (status !== 'C' && status !== 'S') continue;
    const target = mapping.split(/\s+/);
    if (target.length !== 1) throw new Error(`C/S mapping is not 1:1: ${raw}`);
    out.push([parseInt(code, 16), parseInt(target[0], 16)]);
  }
  out.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < out.length; i++) if (out[i][0] === out[i - 1][0]) throw new Error(`duplicate source ${out[i][0].toString(16)}`);
  return out;
}

function sqlLiterals(mappings = simpleCaseFoldMappings()) {
  const from = mappings.map(([s]) => String.fromCodePoint(s)).join('');
  const to = mappings.map(([, t]) => String.fromCodePoint(t)).join('');
  if (from.includes("'") || to.includes("'") || from.includes('\\') || to.includes('\\')) throw new Error('unexpected quote/backslash');
  return { from, to };
}

module.exports = { simpleCaseFoldMappings, sqlLiterals, FILE };

if (require.main === module) {
  if (process.argv.includes('--json')) console.log(JSON.stringify(simpleCaseFoldMappings()));
  else { const { from, to } = sqlLiterals(); console.log(`'${from}'`); console.log(`'${to}'`); }
}
