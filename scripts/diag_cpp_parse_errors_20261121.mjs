// Diagnose why a C/C++ file reports parseErrors: list every ERROR / MISSING node with its line
// and source, for the raw parse and for the macro-aware parse (macro_mask.parseCFamilyAsync).
// Usage: node diag_cpp_parse_errors_20261121.mjs <file> [language=cpp]
import fs from 'node:fs';
import { getParser } from '../tools/master-architect/lib/segmenter.js';
import { parseCFamilyAsync, countParseErrors } from '../tools/master-architect/lib/macro_mask.js';

const file = process.argv[2];
const lang = process.argv[3] || 'cpp';
const src = fs.readFileSync(file, 'utf8');
const lines = src.split('\n');
const parser = getParser(lang);

function errors(root) {
  const out = [];
  const walk = (n) => {
    if (n.type === 'ERROR' || n.isMissing) {
      out.push(n);
      if (n.type === 'ERROR') return;            // don't list every node inside one error
    }
    if (!n.hasError && !n.isMissing) return;     // subtree is clean
    for (let i = 0; i < n.childCount; i++) walk(n.child(i));
  };
  walk(root);
  return out;
}
function report(label, tree) {
  const errs = errors(tree.rootNode);
  console.log(`\n=== ${label}: ${errs.length} error node(s), countParseErrors=${countParseErrors(tree)}`);
  for (const e of errs.slice(0, 15)) {
    const r0 = e.startPosition.row, r1 = e.endPosition.row;
    const kind = e.isMissing ? `MISSING '${e.type}'` : 'ERROR';
    const parent = e.parent ? e.parent.type : '-';
    console.log(`--- ${kind} lines ${r0 + 1}-${r1 + 1} (parent ${parent}, ${e.endIndex - e.startIndex} bytes)`);
    for (let r = Math.max(0, r0 - 2); r <= Math.min(lines.length - 1, Math.min(r1, r0 + 4) + 1); r++) {
      console.log(`${String(r + 1).padStart(5)}${r >= r0 && r <= r1 ? ' >' : '  '} ${lines[r].slice(0, 130)}`);
    }
  }
}
report('raw parse', parser.parse(src));
const masked = await parseCFamilyAsync(parser, src);
report('macro-aware parse', masked.tree);
for (const k of Object.keys(masked)) if (k !== 'tree') console.log(`masked.${k}:`, JSON.stringify(masked[k]).slice(0, 300));
