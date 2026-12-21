#!/bin/bash
# Timed full scan (SCAN_TIMING=1) of the llama.cpp copy with a throwaway DB.
K=/fast/build/keep
OUT=$K/scantimed
rm -rf $OUT; mkdir -p $OUT
cp -a $K/scanprof/repo $OUT/repo
cd /tank/projects/mcp-sandbox-public/tools/master-architect
export MASTER_ARCHITECT_DB=$OUT/test.db SCAN_TIMING=1
node --expose-gc --input-type=module -e "
import { scanProject } from './lib/scan.js';
const t0 = Date.now();
await scanProject('$OUT/repo', 'scantimed', { userId: 'scantimed' });
console.error('SCAN_MS', Date.now() - t0);
process.exit(0);
" > $OUT/run.log 2>&1
echo done >> $OUT/run.log
