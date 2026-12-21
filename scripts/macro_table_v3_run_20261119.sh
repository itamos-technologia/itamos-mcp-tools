#!/bin/bash
O=/fast/build/keep/macrotable_v3.out
cd /tank/projects/mcp-sandbox-public/tools/master-architect
timeout 1200 node --expose-gc /tank/projects/mcp-sandbox-public/scripts/macro_table_v3_20261119.mjs /fast/build/keep/scanprof/repo > $O 2>&1
echo "done $?" >> $O
