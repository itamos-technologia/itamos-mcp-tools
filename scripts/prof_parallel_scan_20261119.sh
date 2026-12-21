#!/bin/bash
# Main-thread CPU profile of the parallel scan (same repo copy, throwaway DB).
set -uo pipefail
K=/fast/build/keep
OUT=$K/scannew
rm -rf $OUT; mkdir -p $OUT
cp -a $K/scanprof/repo $OUT/repo
cd /tank/projects/mcp-sandbox-public/tools/master-architect
export MASTER_ARCHITECT_DB=$OUT/test.db
timeout 240 node --expose-gc --cpu-prof --cpu-prof-dir=$OUT/prof --input-type=module -e "
import { scanProject } from './lib/scan.js';
import { poolStats } from './lib/scan_pool.js';
const t0 = Date.now();
setTimeout(() => { console.log('PROFILE_CUT', Date.now() - t0, JSON.stringify(poolStats())); process.exit(0); }, 150000);
const r = await scanProject('$OUT/repo', 'scanprof', { userId: 'scannew' });
console.log('SCAN_MS', Date.now() - t0, JSON.stringify(poolStats()));
process.exit(0);
" > $OUT/run.log 2>&1
echo done
