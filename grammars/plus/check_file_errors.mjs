// Parse ONE file with a given grammar build and show where it fails (compare_plus.mjs is the
// corpus-wide view; this is the single-file one, for finding what a new plus rule must cover).
//   node check_file_errors.mjs <grammar-package> <file> [node-type [text-filter]]
// <grammar-package>: a folder in grammars/ (tree-sitter-cpp-plus, a bisect build such as
//   tree-sitter-cpp-plus-e10, ...) or a package in grammars/node_modules (stock tree-sitter-cpp).
// Prints every ERROR / MISSING node with its line, the rule it sits in, and the source line.
// With [node-type]: also every node of that type with its S-expression tree, optionally only
// those whose source contains [text-filter]. Exit code 1 when the file has errors.
//   node check_file_errors.mjs tree-sitter-cpp     X.hpp
//   node check_file_errors.mjs tree-sitter-cpp-plus X.hpp using_declaration typename
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const G = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.join(G, 'package.json'));
const Parser = createRequire(path.join(G, '../tools/master-architect/package.json'))('tree-sitter');
const [pkg, file, nodeType, filter] = process.argv.slice(2);
if (!pkg || !file) {
  console.error('usage: node check_file_errors.mjs <grammar-package> <file> [node-type [text-filter]]');
  process.exit(2);
}
const local = path.join(G, pkg);
const grammar = req(fs.existsSync(path.join(local, 'package.json')) ? local : pkg);
const p = new Parser();
p.setLanguage(grammar.default || grammar);
const src = fs.readFileSync(file, 'utf8');
const tree = p.parse(src);
const found = [];
const walk = (n) => {
  if (n.type === 'ERROR' || n.isMissing) { found.push(n); if (n.type === 'ERROR') return; }
  if (!n.hasError && !n.isMissing) return;
  for (let i = 0; i < n.childCount; i++) walk(n.child(i));
};
walk(tree.rootNode);
console.log(`${pkg}: ${found.length} error node(s) in ${path.basename(file)}`);
for (const e of found.slice(0, 20)) {
  // the parent rule is where the grammar gave up: usually the rule a plus group has to extend
  const where = e.parent ? ` in ${e.parent.type}` : '';
  console.log(`  ${e.isMissing ? "MISSING '" + e.type + "'" : 'ERROR'} line ${e.startPosition.row + 1}${where}: ${src.split('\n')[e.startPosition.row].trim().slice(0, 100)}`);
}
if (found.length > 20) console.log(`  ... ${found.length - 20} more`);
// optional: print every node of one type (its line and S-expression tree), e.g. to see how a
// new plus rule parsed it; [text-filter] keeps only nodes whose source contains that text.
//   node check_file_errors.mjs tree-sitter-cpp-plus X.hpp using_declaration typename
const q = [];
const find = (n) => {
  if (n.type === nodeType && (!filter || n.text.includes(filter))) q.push(n);
  for (let i = 0; i < n.namedChildCount; i++) find(n.namedChild(i));
};
if (nodeType) {
  find(tree.rootNode);
  console.log(`${q.length} ${nodeType} node(s)${filter ? ` containing '${filter}'` : ''}:`);
}
for (const u of q.slice(0, 20)) {
  console.log(`  line ${u.startPosition.row + 1}: ${u.text.split('\n')[0].trim().slice(0, 100)}`);
  console.log(`    ${u.toString().slice(0, 300)}`);
}
if (q.length > 20) console.log(`  ... ${q.length - 20} more`);

process.exitCode = found.length ? 1 : 0;

