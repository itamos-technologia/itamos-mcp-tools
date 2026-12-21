// ELSE_IF_FLAT_20261121: `else if` chains must come out as sibling branches of ONE if_statement:
//   if_statement > if_branch | else_if_branch | else_if_branch | else_clause
// Also: braceless `else if (x) stmt;` keeps the old nested layout, and invariants hold.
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

async function chain(label, lang, src, expect) {
  const { segments } = await segmentFile(`/tmp/t.${lang}`, src, lang, false);
  check(segments, label);
  console.log(label);
  let ifSeg = null;
  for (const [needle, kind] of expect) {
    const p = pathTo(segments, lineOf(src, needle));
    const i = p.findIndex(s => s.kind === kind);
    const parent = i > 0 ? p[i - 1] : null;
    const ok = i > 0 && parent.kind === 'if_statement' && (ifSeg === null || parent === ifSeg);
    if (ok && ifSeg === null) ifSeg = parent;
    if (!ok) bad++;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${needle.padEnd(10)} ${p.map(s => `${s.kind}[${s.startLine}-${s.endLine}]`).join(' > ')}`
      + (ok ? `   name: ${p[i].name}` : ''));
  }
  if (ifSeg) console.log(`  branches under the if: ${ifSeg.children.filter(c => c.kind !== 'whitespace').map(c => c.kind).join(', ')}`);
}

await chain('js 3-way else-if', 'javascript', `function f(x) {
  if (x === 1) {
${pad('    ', 6)}    one();
  } else if (x === 2) {
${pad('    ', 6)}    two();
  } else if (x === 3) {
${pad('    ', 6)}    three();
  } else {
${pad('    ', 6)}    four();
  }
}
`, [['one();', 'if_branch'], ['two();', 'else_if_branch'], ['three();', 'else_if_branch'], ['four();', 'else_clause']]);

await chain('cpp 3-way else-if', 'cpp', `int f(int x)
{
    if (x == 1)
    {
${pad('        ', 6)}        one();
    }
    else if (x == 2)
    {
${pad('        ', 6)}        two();
    }
    else if (x == 3)
    {
${pad('        ', 6)}        three();
    }
    else
    {
${pad('        ', 6)}        four();
    }
    return 0;
}
`, [['one();', 'if_branch'], ['two();', 'else_if_branch'], ['three();', 'else_if_branch'], ['four();', 'else_clause']]);

// else-if chain without a final else
await chain('js else-if, no final else', 'javascript', `function g(x) {
  if (x === 1) {
${pad('    ', 8)}    one();
  } else if (x === 2) {
${pad('    ', 8)}    two();
  }
}
`, [['one();', 'if_branch'], ['two();', 'else_if_branch']]);

// braceless else-if: kept as else_clause > if_statement (no block to address)
{
  const src = `function h(x) {
  if (x === 1) {
${pad('    ', 10)}    one();
  } else if (x === 2) two();
  else three();
}
`;
  const { segments } = await segmentFile('/tmp/t.js', src, 'javascript', false);
  check(segments, 'braceless');
  const p = pathTo(segments, lineOf(src, 'two();'));
  const ok = p.some(s => s.kind === 'else_clause');
  if (!ok) bad++;
  console.log(`braceless else-if\n  ${ok ? 'OK  ' : 'FAIL'} two();     ${p.map(s => `${s.kind}[${s.startLine}-${s.endLine}]`).join(' > ')}`);
}

console.log(bad ? `\nRESULT: ${bad} problem(s)` : '\nRESULT: all checks passed');
process.exit(bad ? 1 : 0);
