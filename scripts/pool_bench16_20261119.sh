#!/bin/bash
O=/fast/build/keep/poolbench16.out
SCAN_POOL_MAX=16 timeout 300 node /tank/projects/mcp-sandbox-public/scripts/pool_bench_20261119.mjs /fast/build/keep/scanprof/repo > $O 2>&1
echo "exit $?" >> $O
