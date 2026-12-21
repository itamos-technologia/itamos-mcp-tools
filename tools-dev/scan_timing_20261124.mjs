// Offline timing of a full scan (2026-11-24): which phase blocks the event loop at the end of a big scan.
//   MASTER_ARCHITECT_DB=/fast/build/scan-timing/test.db SCAN_TIMING=1 node tools-dev/scan_timing_20261124.mjs <dir>
// Also measures the longest event-loop stall while the scan runs (a timer that should fire every 100 ms).
import { scanProject } from '../tools/master-architect/lib/scan.js';

const dir = process.argv[2];
if (!process.env.MASTER_ARCHITECT_DB?.startsWith('/fast/build/scan-timing/')) { console.error('scratch DB only'); process.exit(2); }
const t0 = Date.now();
let last = Date.now(), worst = 0, worstAt = 0, stage = 'start';
const stalls = [];
const tick = setInterval(() => {
  const now = Date.now(), gap = now - last - 100;
  if (gap > 1000) stalls.push({ at_s: ((last - t0) / 1000).toFixed(1), stall_s: (gap / 1000).toFixed(1), after: stage });
  if (gap > worst) { worst = gap; worstAt = last - t0; }
  last = now;
}, 100);
const r = await scanProject(dir, 'timing-test', {
  onProgress: (s, done, total) => { stage = `${s} ${done}/${total}`; },
});
clearInterval(tick);
console.log(JSON.stringify({ seconds: (Date.now() - t0) / 1000, files: r?.files_total ?? r?.summary?.files_total }, null, 0));
console.log('stalls over 1 s:', JSON.stringify(stalls));
console.log(`worst stall ${(worst / 1000).toFixed(1)} s at ${(worstAt / 1000).toFixed(1)} s`);
