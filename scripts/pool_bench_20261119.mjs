// Pool benchmark: parse every supported file of a repo through lib/scan_pool.js (no DB).
// Usage: SCAN_POOL_MAX=N node pool_bench_20261119.mjs <repo dir>
import fs from 'node:fs';
import path from 'node:path';
const MA = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib';
const { detectLanguage, isIgnoredDir, isIgnoredFile } = await import(`${MA}/registry.js`);
const { beginScan, endScan, parseInPool, poolStats } = await import(`${MA}/scan_pool.js`);

const root = process.argv[2];
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (!isIgnoredDir(e.name)) walk(p); }
    else if (e.isFile() && !isIgnoredFile(e.name)) {
      const det = detectLanguage(p);
      if (det && det.kind === 'supported' && fs.statSync(p).size < 2 * 1024 * 1024) files.push({ p, det });
    }
  }
})(root);

const sums = {}; let errors = 0; const slow = [];
const t0 = Date.now();
beginScan('bench');
await Promise.all(files.map(async (f) => {
  const r = await parseInPool('bench', { absPath: f.p, language: f.det.language, parserFile: f.det.parserFile });
  if (r.error) errors++;
  let tot = 0;
  for (const [k, v] of Object.entries(r.t || {})) { sums[k] = (sums[k] || 0) + v; tot += v; }
  slow.push([tot, path.relative(root, f.p)]);
}));
endScan('bench');
const wall = (Date.now() - t0) / 1000;
slow.sort((a, b) => b[0] - a[0]);
console.log(JSON.stringify({ pool: poolStats().max, files: files.length, errors, wall_s: wall,
  phase_s: Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, +(v / 1000).toFixed(1)])),
  slowest: slow.slice(0, 8).map(([t, p]) => `${(t / 1000).toFixed(1)}s ${p}`) }, null, 1));
process.exit(0);
