// Experiment (2026-11-19): preprocessor-style masking from the project's own #defines,
// versus a plain parse and the current trial-and-error loop (parseTreeAsync).
// Usage: node macro_table_experiment_20261119.mjs <repo dir> [--no-old]
import fs from 'node:fs';
import path from 'node:path';
const MA = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib';
const { detectLanguage, isIgnoredDir, isIgnoredFile } = await import(`${MA}/registry.js`);
const seg = await import(`${MA}/segmenter.js`);
const { countParseErrors } = await import(`${MA}/macro_mask.js`);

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

// ── 1. macro table: every #define in the repo (with \ continuations) ──
const ATTR = /^(?:__attribute__\s*\(|__declspec\s*\(|extern\s*"C"|inline\b|static\b|__inline\b|__forceinline\b|constexpr\b|__host__|__device__|__global__|__forceinline__|\[\[|alignas\s*\(|__restrict\b|restrict\b|noexcept\b|virtual\b|explicit\b|const\b|volatile\b)/;
const blankable = new Set(), valued = new Set();
let tTable = performance.now();
// v2: function-like macros whose body is empty or attribute-like are blanked together with
// their argument list (NAME(...)); plus a small built-in list of common macros that are
// defined outside a project (system / toolkit headers).
const blankableFn = new Set();
const EXTERNAL = ['__THROW', '__THROWNL', '__wur', '__attribute_pure__', '__attribute_const__', '__attribute_malloc__',
  '__attribute_deprecated__', '__always_inline', '__extern_inline', '__extern_always_inline', '__BEGIN_DECLS', '__END_DECLS',
  'WINAPI', 'APIENTRY', 'CALLBACK', 'WINAPIV', '__cdecl', '__stdcall', '__fastcall', '__vectorcall', 'NOEXCEPT',
  'Q_OBJECT', 'Q_GADGET', 'Q_DECL_EXPORT', 'Q_DECL_IMPORT', 'Q_INVOKABLE', 'CV_EXPORTS', 'CV_EXPORTS_W',
  'GTEST_API_', 'PROTOBUF_EXPORT', 'ABSL_MUST_USE_RESULT', 'TORCH_API', 'C10_API', 'CAFFE2_API'];
const EXTERNAL_FN = ['__nonnull', '__attribute_format_arg__', '__attr_access', '_Printf_format_string_', 'Q_PROPERTY',
  'Q_DECLARE_METATYPE', 'ABSL_ATTRIBUTE_UNUSED', 'GTEST_DISALLOW_COPY_AND_ASSIGN_', 'C10_DEPRECATED_MESSAGE'];
for (const n of EXTERNAL) blankable.add(n);
for (const n of EXTERNAL_FN) blankableFn.add(n);
for (const f of files) {
  const text = fs.readFileSync(f.p, 'utf8');
  const re = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)(\()?((?:[^\n\\]|\\\n|\\.)*)$/gm;
  let m;
  while ((m = re.exec(text))) {
    let rest = m[3].replace(/\\\n/g, ' ').replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
    if (m[2]) {                                              // function-like: NAME(params) body
      const close = rest.indexOf(')');
      if (close < 0) continue;
      const body = rest.slice(close + 1).trim();
      if (body === '' || ATTR.test(body)) blankableFn.add(m[1]);
      continue;
    }
    const body = rest.trim();
    if (body === '' || ATTR.test(body)) blankable.add(m[1]); else valued.add(m[1]);
  }
}
tTable = performance.now() - tTable;

function maskText(text) {
  const out = text.split('');
  const blankRange = (s, e) => { for (let i = s; i < e; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' '; };
  const lineStartOf = (i) => text.lastIndexOf('\n', i - 1) + 1;
  const onPreprocLine = (i) => /^[ \t]*#/.test(text.slice(lineStartOf(i), i + 1));
  // inactive branches: keep the first branch of every #if/#ifdef/#ifndef; blank #elif/#else ... up to #endif
  const lineRe = /^[ \t]*#[ \t]*(if|ifdef|ifndef|elif|else|endif)\b.*$/gm;
  const stack = []; let m;
  while ((m = lineRe.exec(text))) {
    const d = m[1];
    if (d === 'if' || d === 'ifdef' || d === 'ifndef') stack.push({ inactiveFrom: -1 });
    else if (d === 'elif' || d === 'else') { const top = stack[stack.length - 1]; if (top && top.inactiveFrom < 0) top.inactiveFrom = m.index; }
    else if (d === 'endif') { const top = stack.pop(); if (top && top.inactiveFrom >= 0) blankRange(top.inactiveFrom, m.index); }
  }
  // object-like table macros (blank if ANY definition is empty or attribute-like), outside preprocessor lines
  // function-like attribute macros: blank NAME(...) including the balanced argument list
  const wordRe = /[A-Za-z_]\w*/g;
  let w;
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
      } else if (!isObj) continue;   // function-like name without a call: leave it
    }
    blankRange(w.index, end);
  }
  return out.join('');
}

const tot = { plain: { ms: 0, err: 0, clean: 0 }, table: { ms: 0, err: 0, clean: 0 }, old: { ms: 0, err: 0, clean: 0 } };
const worse = [];
for (const f of files) {
  const text = fs.readFileSync(f.p, 'utf8');
  const parser = seg.getParser(f.lang);
  let t = performance.now(); let tree = parser.parse(text); const ePlain = countParseErrors(tree);
  tot.plain.ms += performance.now() - t; tot.plain.err += ePlain; if (!ePlain) tot.plain.clean++; tree = null;
  t = performance.now(); const masked = maskText(text); tree = parser.parse(masked); const eTable = countParseErrors(tree);
  tot.table.ms += performance.now() - t; tot.table.err += eTable; if (!eTable) tot.table.clean++; tree = null;
  let eOld = null;
  if (runOld) {
    t = performance.now(); const r = await seg.parseTreeAsync(text, f.lang, f.p); eOld = countParseErrors(r.tree || { rootNode: r.rootNode });
    tot.old.ms += performance.now() - t; tot.old.err += eOld; if (!eOld) tot.old.clean++;
    if (eTable > eOld) worse.push(`${path.relative(root, f.p)}: table ${eTable} vs old ${eOld} (plain ${ePlain})`);
  }
  await new Promise((r) => setImmediate(r));
}
const s = (o) => ({ seconds: +(o.ms / 1000).toFixed(1), errors: o.err, clean_files: o.clean });
console.log(JSON.stringify({ files: files.length, macro_table: { blankable: blankable.size, valued: valued.size, build_ms: +tTable.toFixed(0) },
  plain: s(tot.plain), table: s(tot.table), old: runOld ? s(tot.old) : 'skipped',
  table_worse_than_old: worse.length, examples: worse.slice(0, 12) }, null, 1));
process.exit(0);
