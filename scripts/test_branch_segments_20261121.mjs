// BRANCH_SEGMENTS_20261121 / DECORATED_DEFS_20261121 test: runs the segmenter directly (no server).
// 1. structural invariants on real files: top level covers the whole source gaplessly; every
//    container's children are contiguous, ordered and inside their parent
// 2. the two reported cases: KernelWriterAssembly.py `elif ...isInt8x4()` branch and the 90 KB
//    decorated SolutionStructs.assignDerivedParameters, plus CompoundPredicates (@classmethod)
// 3. JS else-if / try-catch-finally and C++ if/else snippets
import fs from 'node:fs';
import { segmentFile } from '../tools/master-architect/lib/segmenter.js';

const T = '/tank/projects/tensile-gfx906-ints/tensile-src';
let bad = 0;

function check(segs, source, label, parent) {
  if (!parent) {
    if (segs[0].startByte !== 0 || segs[segs.length - 1].endByte !== source.length) {
      console.log(`  INVARIANT ${label}: top level does not cover the file`); bad++;
    }
  }
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (i > 0 && segs[i - 1].endByte !== s.startByte) {
      console.log(`  INVARIANT ${label}: gap/overlap before ${s.kind} line ${s.startLine} (${segs[i-1].endByte} vs ${s.startByte}) parent=${parent ? parent.kind + '@' + parent.startLine : 'top'}`); bad++;
    }
    if (parent && (s.startByte < parent.startByte || s.endByte > parent.endByte)) {
      console.log(`  INVARIANT ${label}: ${s.kind}@${s.startLine} outside parent ${parent.kind}@${parent.startLine}`); bad++;
    }
    if (s.children && s.children.length) check(s.children, source, label, s);
  }
}
function count(segs) { let n = 0; for (const s of segs) { n++; if (s.children) n += count(s.children); } return n; }
// deepest chain of segments containing a 1-based line
function pathTo(segs, line, acc = []) {
  for (const s of segs) {
    if (s.kind === 'whitespace') continue;
    if (s.startLine <= line && line <= s.endLine) {
      acc.push(s);
      if (s.children) pathTo(s.children, line, acc);
      break;
    }
  }
  return acc;
}
const show = (p) => p.map(s => `${s.kind}[${s.startLine}-${s.endLine}]${s.name ? ' ' + String(s.name).slice(0, 50) : ''}`).join('\n      > ');

async function run(label, file, language, content) {
  const src = content ?? fs.readFileSync(file, 'utf8');
  const t0 = Date.now();
  const { segments, hasParseErrors } = await segmentFile(file, src, language, false);
  check(segments, src, label);
  console.log(`${label}: ${count(segments)} segments, parseErrors=${hasParseErrors}, ${Date.now() - t0} ms`);
  return { segments, src };
}
const lineOf = (src, needle) => src.slice(0, src.indexOf(needle)).split('\n').length;

// --- 1+2: Python, the reported cases
{
  const { segments, src } = await run('KernelWriterAssembly.py', `${T}/Tensile/KernelWriterAssembly.py`, 'python');
  const ln = lineOf(src, '    elif kernel["ProblemType"]["DataType"].isInt8x4():\n      for blockB');
  const p = pathTo(segments, ln + 2);
  console.log(`  elif isInt8x4 (line ${ln}) ->\n      > ${show(p)}`);
  if (!p.some(s => s.kind === 'elif_clause')) { console.log('  FAIL: elif branch not addressable'); bad++; }
}
{
  const { segments, src } = await run('SolutionStructs.py', `${T}/Tensile/SolutionStructs.py`, 'python');
  const ln = lineOf(src, 'UnrollLoopEfficiencyEnable does not support f16/bf16');
  const p = pathTo(segments, ln);
  console.log(`  UnrollLoopEfficiency reject (line ${ln}) ->\n      > ${show(p)}`);
  const leaf = p[p.length - 1];
  console.log(`  deepest segment: ${leaf.endByte - leaf.startByte} bytes`);
  if (leaf.endByte - leaf.startByte > 4000) { console.log('  FAIL: still a huge block'); bad++; }
}
{
  const { segments, src } = await run('Contractions.py', `${T}/Tensile/Contractions.py`, 'python');
  const ln = lineOf(src, "rv += [cls('LeadingFree0SizesGreaterOrEqual'");
  const p = pathTo(segments, ln);
  console.log(`  CompoundPredicates body (line ${ln}) ->\n      > ${show(p)}`);
  if (p.length < 3) { console.log('  FAIL: decorated method not split'); bad++; }
}
await run('Common.py', `${T}/Tensile/Common.py`, 'python');
await run('DataType.py', `${T}/Tensile/DataType.py`, 'python');

// --- 3: JS / C++ snippets
const js = `function f(x) {
${'  let pad = 0;\n'.repeat(3)}  if (x === 1) {
    a(); b();
    c();
  } else if (x === 2) {
    d(); e();
    f2();
  } else {
    g(); h();
  }
  try {
    risky(); more();
  } catch (e) {
    log(e); retry();
  } finally {
    done(); close();
  }
${'  pad++;\n'.repeat(12)}}
`;
{
  const { segments, src } = await run('snippet.js', '/tmp/snippet.js', 'javascript', js);
  for (const needle of ['d(); e();', 'g(); h();', 'log(e); retry();', 'done(); close();']) {
    console.log(`  ${needle.padEnd(18)} -> ${show(pathTo(segments, lineOf(src, needle)))}`);
  }
}
const cpp = `int f(int x)
{
${'    int pad = 0;\n'.repeat(12)}    if (x == 1)
    {
        a(); b();
        c();
    }
    else
    {
        d(); e();
        g();
    }
    return 0;
}
`;
{
  const { segments, src } = await run('snippet.cpp', '/tmp/snippet.cpp', 'cpp', cpp);
  console.log(`  else body -> ${show(pathTo(segments, lineOf(src, 'd(); e();')))}`);
}
// regression check on JS/C++ sources that had nothing to do with the bug
await run('segmenter.js', '/tank/projects/mcp-sandbox-public/tools/master-architect/lib/segmenter.js', 'javascript');
await run('server-sandbox.js', '/tank/projects/mcp-sandbox-public/server-sandbox.js', 'javascript');
await run('DataInitialization.hpp', `${T}/Tensile/Source/client/include/DataInitialization.hpp`, 'cpp');
await run('ContractionSolution.cpp', `${T}/Tensile/Source/lib/source/ContractionSolution.cpp`, 'cpp');

console.log(bad ? `\nRESULT: ${bad} problem(s)` : '\nRESULT: all checks passed');
process.exit(bad ? 1 : 0);
