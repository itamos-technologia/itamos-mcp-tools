// ELSE_IF_FLAT_20261121 (b): the two cases whose sample functions were under the 25-line
// function-split threshold in the first test; same checks with functions long enough to split.
import { segmentFile } from '../tools/master-architect/lib/segmenter.js';

let bad = 0;
function check(segs, label, parent) {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (i > 0 && segs[i - 1].endByte !== s.startByte) { console.log(`  INVARIANT ${label}: gap/overlap at line ${s.startLine}`); bad++; }
    if (parent && (s.startByte < parent.startByte || s.endByte > parent.endByte)) { console.log(`  INVARIANT ${label}: outside parent at line ${s.startLine}`); bad++; }
    if (s.children) check(s.children, label, s);
  }
}
function pathTo(segs, line, acc = []) {
  for (const s of segs) {
    if (s.kind === 'whitespace') continue;
    if (s.startLine <= line && line <= s.endLine) { acc.push(s); if (s.children) pathTo(s.children, line, acc); break; }
  }
  return acc;
}
const lineOf = (src, needle) => src.slice(0, src.indexOf(needle)).split('\n').length;
const pad = (ind, n) => `${ind}x = x + 1;\n`.repeat(n);
const fmt = (p) => p.map(s => `${s.kind}[${s.startLine}-${s.endLine}]`).join(' > ');

async function run(label, src, expect) {
  const { segments } = await segmentFile('/tmp/t.js', src, 'javascript', false);
  check(segments, label);
  console.log(label);
  for (const [needle, kind, parentKind] of expect) {
    const p = pathTo(segments, lineOf(src, needle));
    const i = p.findIndex(s => s.kind === kind);
    const ok = i > 0 && p[i - 1].kind === parentKind;
    if (!ok) bad++;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${needle.padEnd(10)} ${fmt(p)}`);
  }
}

await run('js else-if, no final else', `function g(x) {
  if (x === 1) {
${pad('    ', 14)}    one();
  } else if (x === 2) {
${pad('    ', 14)}    two();
  }
}
`, [['one();', 'if_branch', 'if_statement'], ['two();', 'else_if_branch', 'if_statement']]);

// braceless else-if: no block to address, so it stays else_clause > if_statement (old layout)
await run('braceless else-if', `function h(x) {
  if (x === 1) {
${pad('    ', 30)}    one();
  } else if (x === 2) two();
  else three();
}
`, [['one();', 'if_branch', 'if_statement'], ['two();', 'else_clause', 'if_statement']]);

console.log(bad ? `\nRESULT: ${bad} problem(s)` : '\nRESULT: all checks passed');
process.exit(bad ? 1 : 0);
