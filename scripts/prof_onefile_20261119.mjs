// Profile the scanner's per-file path on ONE file (same steps as scan_worker.js), main thread.
// Usage: node --cpu-prof --cpu-prof-dir=DIR prof_onefile_20261119.mjs <file>
import fs from 'node:fs';
const MA = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib';
const { detectLanguage, getParser } = await import(`${MA}/registry.js`);
const { parseTreeAsync } = await import(`${MA}/segmenter.js`);
const { SHARED_PARSERS, collectExternalRefs } = await import(`${MA}/scan.js`);

const file = process.argv[2];
const content = fs.readFileSync(file, 'utf8');
const det = detectLanguage(file);
const t = {}; let t0 = performance.now();
const lap = (k) => { const n = performance.now(); t[k] = +(n - t0).toFixed(1); t0 = n; };
const parser = await getParser(det.language, det.parserFile); lap('parser');
const { rootNode } = await parseTreeAsync(content, det.language, file); lap('parseTreeAsync');
const analysis = SHARED_PARSERS[det.language](rootNode, content); lap('walk');
collectExternalRefs(content, det.language, analysis); lap('ext');
// Reference: one plain tree-sitter parse of the same text, no masking.
const Parser = (await import(`${MA}/../node_modules/tree-sitter/index.js`)).default;
const lang = (await import(`${MA}/../node_modules/tree-sitter-${det.language === 'cpp' ? 'cpp' : 'c'}/bindings/node/index.js`)).default;
const p = new Parser(); p.setLanguage(lang);
t0 = performance.now();
const raw = p.parse(content, undefined, { bufferSize: 1 << 22 }); lap('plain_tree_sitter_parse');
console.log(JSON.stringify({ file, language: det.language, bytes: content.length, lines: content.split('\n').length,
  modules: analysis.modules.length, raw_has_error: raw.rootNode.hasError, ms: t }, null, 1));
process.exit(0);
