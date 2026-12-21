#!/bin/bash
O=/fast/build/keep/macrotable.out
cd /tank/projects/mcp-sandbox-public/tools/master-architect
echo "=== new only" > $O
node --expose-gc /tank/projects/mcp-sandbox-public/scripts/macro_table_experiment_20261119.mjs /fast/build/keep/scanprof/repo --no-old >> $O 2>&1
echo "=== with old loop" >> $O
timeout 900 node --expose-gc /tank/projects/mcp-sandbox-public/scripts/macro_table_experiment_20261119.mjs /fast/build/keep/scanprof/repo >> $O 2>&1
echo "done $?" >> $O
