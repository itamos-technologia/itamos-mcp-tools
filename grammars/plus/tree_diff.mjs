// Where do two grammar builds give different trees for the same file? Walks both trees in step and
// prints the first diverging nodes with their line and source, plus each side's S-expression there.
//   node tree_diff.mjs <stock-package> <plus-package> <file>
// Packages are resolved like check_file_errors.mjs: a folder in grammars/, else grammars/node_modules.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const G = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(G, 'package.json'));
const Parser = createRequire(path.join(G, '../tools/master-architect/package.json'))('tree-sitter');
const load = (pkg) => {
  const local = path.join(G, pkg);
  const g = req(fs.existsSync(path.join(local, 'package.json')) ? local : pkg);
  const p = new Parser(); p.setLanguage(g.default || g); return p;
};
const [aPkg, bPkg, file] = process.argv.slice(2);
if (!aPkg || !bPkg || !file) { console.error('usage: node tree_diff.mjs <pkg-a> <pkg-b> <file>'); process.exit(2); }
const src = fs.readFileSync(file, 'utf8');
const lines = src.split('\n');
const a = load(aPkg).parse(src).rootNode, b = load(bPkg).parse(src).rootNode;

const diffs = [];
function cmp(x, y) {
  if (diffs.length >= 5) return;
  const same = x.type === y.type && x.startIndex === y.startIndex && x.endIndex === y.endIndex
    && x.namedChildCount === y.namedChildCount;
  if (!same) { diffs.push([x, y]); return; }
  for (let i = 0; i < x.namedChildCount; i++) cmp(x.namedChild(i), y.namedChild(i));
}
cmp(a, b);
console.log(`${path.basename(file)}: ${a.toString() === b.toString() ? 'IDENTICAL' : diffs.length + ' diverging point(s) (first 5 shown)'}`);
for (const [x, y] of diffs) {
  const r = Math.min(x.startPosition.row, y.startPosition.row);
  console.log(`--- line ${r + 1}: ${lines[r].trim().slice(0, 140)}`);
  console.log(`  ${aPkg}: ${x.type} [${x.startPosition.row + 1}:${x.startPosition.column}] parent=${x.parent?.type}`);
  console.log(`    ${x.toString().slice(0, 260)}`);
  console.log(`  ${bPkg}: ${y.type} [${y.startPosition.row + 1}:${y.startPosition.column}] parent=${y.parent?.type}`);
  console.log(`    ${y.toString().slice(0, 260)}`);
}
