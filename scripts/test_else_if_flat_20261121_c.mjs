// ELSE_IF_FLAT_20261121 (c): braceless `} else if (x) stmt;` shares a line with the end of the
// if body, so look the statement up by BYTE position, not by line.
import { segmentFile } from '../tools/master-architect/lib/segmenter.js';

const pad = (ind, n) => `${ind}x = x + 1;\n`.repeat(n);
const src = `function h(x) {
  if (x === 1) {
${pad('    ', 30)}    one();
  } else if (x === 2) two();
  else three();
}
`;
const { segments } = await segmentFile('/tmp/t.js', src, 'javascript', false);
function pathAt(segs, byte, acc = []) {
  for (const s of segs) {
    if (s.kind === 'whitespace') continue;
    if (s.startByte <= byte && byte < s.endByte) { acc.push(s); if (s.children) pathAt(s.children, byte, acc); break; }
  }
  return acc;
}
let bad = 0;
for (const needle of ['two();', 'three();']) {
  const p = pathAt(segments, src.indexOf(needle));
  const i = p.findIndex(s => s.kind === 'else_clause');
  const ok = i > 0 && p[i - 1].kind === 'if_statement';
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${needle.padEnd(9)} ${p.map(s => `${s.kind}[${s.startLine}-${s.endLine}]`).join(' > ')}`);
}
console.log(bad ? `RESULT: ${bad} problem(s)` : 'RESULT: all checks passed');
process.exit(bad ? 1 : 0);
