// scan_worker.js — parse one file per message, in a worker thread (2026-11-19).
// Runs the exact per-file steps of scanProject's parse loop (same parser lookup,
// same SHARED_PARSERS path, same collectExternalRefs) and posts back only plain
// data: the analysis lists and the external refs. The main thread writes the DB.
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import { getParser } from './registry.js';
import { parseTreeFast } from './segmenter.js';   // FASTPARSE_20261119: one plain parse per file
import { SHARED_PARSERS, collectExternalRefs, releaseParseMemory } from './scan.js';

function plain(analysis) {
  // Only the fields the scan uses; everything else (trees, functions) stays here.
  return {
    parse_error: analysis.parse_error || null,
    modules: (analysis.modules || []).map((m) => ({
      name: m.name, kind: m.kind, line_start: m.line_start, line_end: m.line_end,
      methods: (m.methods || []).map((x) => ({ name: x.name, kind: x.kind, line_start: x.line_start, line_end: x.line_end })),
    })),
    imports: analysis.imports || [],
    databases: analysis.databases || [],
    sql_queries: analysis.sql_queries || [],
    lmdb_subdbs: analysis.lmdb_subdbs || [],
    dynamic_loads: analysis.dynamic_loads || [],
  };
}

parentPort.on('message', async (job) => {
  const out = { id: job.id, t: {} };
  const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;   // ms
  let t0 = now();
  const lap = (k) => { const t = now(); out.t[k] = t - t0; t0 = t; };
  try {
    const content = fs.readFileSync(job.absPath, 'utf8');
    lap('read');
    const parser = await getParser(job.language, job.parserFile);
    lap('parser');
    if (!parser) { out.noParser = true; }
    else {
      let analysis;
      const sharedFn = SHARED_PARSERS[job.language];
      if (sharedFn) {
        const { rootNode } = parseTreeFast(content, job.language, job.absPath);
        lap('parse');
        analysis = sharedFn(rootNode, content);
        lap('walk');
      } else {
        analysis = parser.parseFile(content);
        lap('parse');
      }
      try { out.externalRefs = collectExternalRefs(content, job.language, analysis); } catch { out.externalRefs = []; }
      lap('ext');
      out.analysis = plain(analysis);
    }
  } catch (e) {
    out.error = String(e && e.message || e);
  }
  try { parentPort.postMessage(out); }
  catch (e) { parentPort.postMessage({ id: job.id, error: `result not transferable: ${e.message}` }); }
  await releaseParseMemory();
});
