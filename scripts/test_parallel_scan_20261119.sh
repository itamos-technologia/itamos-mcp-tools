#!/bin/bash
# Correctness + speed test of the parallel scan against the reference DB from the old code.
set -uo pipefail
K=/fast/build/keep
REF=$K/scanref_old
if [ ! -f $REF/test.db ]; then
  mkdir -p $REF
  mv $K/scanprof/test.db $K/scanprof/test.db-wal $K/scanprof/test.db-shm $REF/ 2>/dev/null
  mv $K/scanprof/run.log $REF/run_old.log 2>/dev/null
fi
OUT=$K/scannew
rm -rf $OUT; mkdir -p $OUT
cp -a $K/scanprof/repo $OUT/repo
# same absolute paths as the reference? no: compare by relative path + address instead
cd /tank/projects/mcp-sandbox-public/tools/master-architect
export MASTER_ARCHITECT_DB=$OUT/test.db
/usr/bin/time -v node --expose-gc --input-type=module -e "
import { scanProject } from './lib/scan.js';
import { poolStats } from './lib/scan_pool.js';
const t0 = Date.now();
const r = await scanProject('$OUT/repo', 'scanprof', { userId: 'scannew' });
console.log('SCAN_MS', Date.now() - t0, JSON.stringify(poolStats()));
process.exit(0);
" > $OUT/run.log 2>&1
echo done
