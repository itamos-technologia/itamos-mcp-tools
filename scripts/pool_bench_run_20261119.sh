#!/bin/bash
# Run the pool benchmark at 1, 8 and 60 workers (each capped at 300 s).
R=/fast/build/keep/scanprof/repo
O=/fast/build/keep/poolbench.out
: > $O
for n in 8 60 1; do
  echo "=== pool $n" >> $O
  SCAN_POOL_MAX=$n timeout 300 node /tank/projects/mcp-sandbox-public/scripts/pool_bench_20261119.mjs $R >> $O 2>&1
  echo "exit $?" >> $O
done
echo done >> $O
