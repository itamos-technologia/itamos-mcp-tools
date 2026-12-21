// BRANCH_SEGMENTS_20261121: JS / C++ / Python snippets whose if/try blocks are over the
// 15-line wrapper threshold, so branch mode is exercised (the first test's snippets were too short).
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
const show = (p) => p.map(s => `${s.kind}[${s.startLine}-${s.endLine}]`).join(' > ');
const lineOf = (src, needle) => src.slice(0, src.indexOf(needle)).split('\n').length;
async function run(label, file, lang, src, needles, mustHave) {
  const { segments } = await segmentFile(file, src, lang, false);
  check(segments, label);
  console.log(label);
  for (const [needle, kind] of needles) {
    const p = pathTo(segments, lineOf(src, needle));
    const ok = p.some(s => s.kind === kind);
    if (!ok) bad++;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${needle.padEnd(16)} ${show(p)}`);
  }
}
const pad = (ind, n) => `${ind}x = x + 1;\n`.repeat(n);
const padPy = (ind, n) => `${ind}x = x + 1\n`.repeat(n);

const js = `function f(x) {
  if (x === 1) {
${pad('    ', 6)}    one();
  } else if (x === 2) {
${pad('    ', 6)}    two();
  } else {
${pad('    ', 6)}    three();
  }
  try {
${pad('    ', 6)}    risky();
  } catch (e) {
${pad('    ', 6)}    caught();
  } finally {
${pad('    ', 6)}    cleanup();
  }
}
`;
await run('snippet.js', '/tmp/s.js', 'javascript', js,
  [['one();', 'if_branch'], ['two();', 'else_clause'], ['three();', 'else_clause'],
   ['risky();', 'try_body'], ['caught();', 'catch_clause'], ['cleanup();', 'finally_clause']]);

const cpp = `int f(int x)
{
    if (x == 1)
    {
${pad('        ', 8)}        one();
    }
    else
    {
${pad('        ', 8)}        two();
    }
    return 0;
}
`;
await run('snippet.cpp', '/tmp/s.cpp', 'cpp', cpp, [['one();', 'if_branch'], ['two();', 'else_clause']]);

const py = `def f(x):
    if x == 1:
${padPy('        ', 6)}        one()
    elif x == 2:
${padPy('        ', 6)}        two()
    else:
${padPy('        ', 6)}        three()
    try:
${padPy('        ', 6)}        risky()
    except ValueError:
${padPy('        ', 6)}        caught()
    finally:
${padPy('        ', 6)}        cleanup()
    for i in range(3):
${padPy('        ', 8)}        loop_body()
    else:
${padPy('        ', 8)}        loop_else()
${padPy('    ', 10)}
class K:
    @staticmethod
    def big(y):
${padPy('        ', 30)}        inside_decorated()
`;
await run('snippet.py', '/tmp/s.py', 'python', py,
  [['one()', 'if_branch'], ['two()', 'elif_clause'], ['three()', 'else_clause'],
   ['risky()', 'try_body'], ['caught()', 'except_clause'], ['cleanup()', 'finally_clause'],
   ['loop_body()', 'loop_body'], ['loop_else()', 'else_clause'], ['inside_decorated()', 'expression_statement']]);

console.log(bad ? `\nRESULT: ${bad} problem(s)` : '\nRESULT: all checks passed');
process.exit(bad ? 1 : 0);
