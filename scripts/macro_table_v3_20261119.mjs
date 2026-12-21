// Experiment v3 (2026-11-19): preprocessor-style masking in ONE pass, compared on SEGMENTS.
//  - project macro table: object-like and function-like #defines whose body is empty or
//    attribute-like are blanked (NAME / NAME(...)); built-in list for common external macros
//    incl. <inttypes.h> format macros (PRId64 ...): blanking them leaves valid adjacent strings
//  - inactive #if branches: keep the first branch, blank #elif/#else ... #endif
//  - grammar gaps: empty-brace default arguments "= {}" before ',' or ')' are blanked
// Compares per file: errors and the segment list (kind, name, line_start, line_end) of
// plain parse / table / old loop (parseTreeAsync).
// Usage: node macro_table_v3_20261119.mjs <repo dir> [--no-old]
import fs from 'node:fs';
import path from 'node:path';
const MA = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib';
const { detectLanguage, isIgnoredDir, isIgnoredFile } = await import(`${MA}/registry.js`);
const seg = await import(`${MA}/segmenter.js`);
const { countParseErrors } = await import(`${MA}/macro_mask.js`);
const { SHARED_PARSERS } = await import(`${MA}/scan.js`);

const root = process.argv[2];
const runOld = !process.argv.includes('--no-old');
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (!isIgnoredDir(e.name)) walk(p); }
    else if (e.isFile() && !isIgnoredFile(e.name)) {
      const det = detectLanguage(p);
      if (det && det.kind === 'supported' && (det.language === 'c' || det.language === 'cpp') && fs.statSync(p).size < 2 * 1024 * 1024)
        files.push({ p, lang: det.language });
    }
  }
})(root);

// ── macro table ──
const ATTR = /^(?:__attribute__\s*\(|__declspec\s*\(|extern\s*"C"|inline\b|static\b|__inline\b|__forceinline\b|constexpr\b|__host__|__device__|__global__|__forceinline__|\[\[|alignas\s*\(|__restrict\b|restrict\b|noexcept\b|virtual\b|explicit\b|const\b|volatile\b)/;
const blankable = new Set(), blankableFn = new Set();
const PRI = [];
for (const p of ['PRI', 'SCN']) for (const c of ['d', 'i', 'u', 'o', 'x', 'X']) for (const w of ['8', '16', '32', '64', 'LEAST8', 'LEAST16', 'LEAST32', 'LEAST64', 'FAST8', 'FAST16', 'FAST32', 'FAST64', 'MAX', 'PTR']) PRI.push(`${p}${c}${w}`);
['__THROW', '__THROWNL', '__wur', '__attribute_pure__', '__attribute_const__', '__attribute_malloc__',
 '__attribute_deprecated__', '__always_inline', '__extern_inline', '__extern_always_inline', '__BEGIN_DECLS', '__END_DECLS',
 'WINAPI', 'APIENTRY', 'CALLBACK', 'WINAPIV', '__cdecl', '__stdcall', '__fastcall', '__vectorcall', 'NOEXCEPT',
 'Q_OBJECT', 'Q_GADGET', 'Q_DECL_EXPORT', 'Q_DECL_IMPORT', 'Q_INVOKABLE', 'CV_EXPORTS', 'CV_EXPORTS_W',
 'GTEST_API_', 'PROTOBUF_EXPORT', 'ABSL_MUST_USE_RESULT', 'TORCH_API', 'C10_API', 'CAFFE2_API', ...PRI].forEach((n) => blankable.add(n));
['__nonnull', '__attribute_format_arg__', '__attr_access', '_Printf_format_string_', 'Q_PROPERTY',
 'Q_DECLARE_METATYPE', 'ABSL_ATTRIBUTE_UNUSED', 'GTEST_DISALLOW_COPY_AND_ASSIGN_', 'C10_DEPRECATED_MESSAGE'].forEach((n) => blankableFn.add(n));
let tTable = performance.now();
for (const f of files) {
  const text = fs.readFileSync(f.p, 'utf8');
  const re = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)(\()?((?:[^\n\\]|\\\n|\\.)*)$/gm;
  let m;
  while ((m = re.exec(text))) {
    const rest = m[3].replace(/\\\n/g, ' ').replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
    if (m[2]) {
      const close = rest.indexOf(')'); if (close < 0) continue;
      const body = rest.slice(close + 1).trim();
      if (body === '' || ATTR.test(body)) blankableFn.add(m[1]);
    } else {
      const body = rest.trim();
      if (body === '' || ATTR.test(body)) blankable.add(m[1]);
    }
  }
}
tTable = performance.now() - tTable;

function maskText(text) {
  const out = text.split('');
  const blankRange = (s, e) => { for (let i = s; i < e; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' '; };
  const onPreprocLine = (i) => /^[ \t]*#/.test(text.slice(text.lastIndexOf('\n', i - 1) + 1, i + 1));
  let m;
  // inactive #if branches: only with MASK_IF=1 (it drops platform-specific functions from the map)
  if (process.env.MASK_IF === '1') {
    const lineRe = /^[ \t]*#[ \t]*(if|ifdef|ifndef|elif|else|endif)\b.*$/gm;
    const stack = [];
    while ((m = lineRe.exec(text))) {
      const d = m[1];
      if (d === 'if' || d === 'ifdef' || d === 'ifndef') stack.push({ inactiveFrom: -1 });
      else if (d === 'elif' || d === 'else') { const top = stack[stack.length - 1]; if (top && top.inactiveFrom < 0) top.inactiveFrom = m.index; }
      else if (d === 'endif') { const top = stack.pop(); if (top && top.inactiveFrom >= 0) blankRange(top.inactiveFrom, m.index); }
    }
  }
  const wordRe = /[A-Za-z_]\w*/g; let w;
  while ((w = wordRe.exec(text))) {
    const name = w[0];
    const isObj = blankable.has(name), isFn = blankableFn.has(name);
    if (!isObj && !isFn) continue;
    if (onPreprocLine(w.index)) continue;
    let end = w.index + name.length;
    if (isFn) {
      let j = end; while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
      if (text[j] === '(') {
        let depth = 0, k = j;
        for (; k < text.length; k++) { if (text[k] === '(') depth++; else if (text[k] === ')' && --depth === 0) break; }
        if (k < text.length) { end = k + 1; wordRe.lastIndex = end; }
      } else if (!isObj) continue;
    }
    blankRange(w.index, end);
  }
  // empty-brace default arguments:  X & p = {}   followed by ',' or ')'
  const brace = /=\s*\{\s*\}(?=\s*[,)])/g;
  while ((m = brace.exec(text))) if (!onPreprocLine(m.index)) blankRange(m.index, m.index + m[0].length);
  return out.join('');
}

const segKey = (analysis) => (analysis.modules || []).map((x) => `${x.kind}|${x.name}|${x.line_start}|${x.line_end}`).join('\n');
const tot = { plain: { ms: 0, err: 0, clean: 0 }, table: { ms: 0, err: 0, clean: 0 }, old: { ms: 0, err: 0, clean: 0 } };
let segSamePlain = 0, segSameTable = 0, segCompared = 0;
const segDiff = [];
for (const f of files) {
  const text = fs.readFileSync(f.p, 'utf8');
  const parser = seg.getParser(f.lang);
  const walkFn = SHARED_PARSERS[f.lang];
  let t = performance.now(); let tree = parser.parse(text); const ePlain = countParseErrors(tree);
  const sPlain = segKey(walkFn(tree.rootNode, text));
  tot.plain.ms += performance.now() - t; tot.plain.err += ePlain; if (!ePlain) tot.plain.clean++; tree = null;
  t = performance.now(); tree = parser.parse(maskText(text)); const eTable = countParseErrors(tree);
  const sTable = segKey(walkFn(tree.rootNode, text));
  tot.table.ms += performance.now() - t; tot.table.err += eTable; if (!eTable) tot.table.clean++; tree = null;
  if (runOld) {
    t = performance.now(); const r = await seg.parseTreeAsync(text, f.lang, f.p);
    const eOld = countParseErrors(r.tree || { rootNode: r.rootNode });
    const sOld = segKey(walkFn(r.rootNode, text));
    tot.old.ms += performance.now() - t; tot.old.err += eOld; if (!eOld) tot.old.clean++;
    segCompared++;
    if (sPlain === sOld) segSamePlain++;
    if (sTable === sOld) segSameTable++;
    else {
      const a = sTable.split('\n').length, b = sOld.split('\n').length;
      segDiff.push(`${path.relative(root, f.p)}: segments table ${a} vs old ${b} (errors table ${eTable}, old ${eOld})`);
    }
  }
  await new Promise((r) => setImmediate(r));
}
const s = (o) => ({ seconds: +(o.ms / 1000).toFixed(1), errors: o.err, clean_files: o.clean });
console.log(JSON.stringify({ files: files.length,
  macro_table: { blankable: blankable.size, blankable_fn: blankableFn.size, build_ms: +tTable.toFixed(0) },
  plain: s(tot.plain), table: s(tot.table), old: runOld ? s(tot.old) : 'skipped',
  segments_same_as_old: runOld ? { plain: segSamePlain, table: segSameTable, of: segCompared } : 'skipped',
  table_segment_differences: segDiff.length, examples: segDiff.slice(0, 15) }, null, 1));
process.exit(0);
