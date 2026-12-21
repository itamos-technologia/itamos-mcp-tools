#!/bin/bash
# Profile the master-architect scan on a COPY of a repo with a throwaway DB (live sandboxes untouched).
# Usage: profile_scan_20261119.sh <repo dir>   -> CPU profile + timing in /fast/build/keep/scanprof
set -euo pipefail
SRC=${1:-/fast/sandboxes/slot_001/llamacpp}
OUT=/fast/build/keep/scanprof
rm -rf $OUT; mkdir -p $OUT
cp -a "$SRC" $OUT/repo
cd /tank/projects/mcp-sandbox-public/tools/master-architect
export MASTER_ARCHITECT_DB=$OUT/test.db
/usr/bin/time -v node --expose-gc --cpu-prof --cpu-prof-dir=$OUT/prof --input-type=module -e "
import { scanProject } from './lib/scan.js';
const t0 = Date.now();
const r = await scanProject('$OUT/repo', 'scanprof', { userId: 'scanprof' });
console.log('SCAN_MS', Date.now() - t0, 'files', r?.files_total ?? r?.stats?.files_total);
process.exit(0);
" > $OUT/run.log 2>&1
echo done
