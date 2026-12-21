#!/bin/bash
O=/fast/build/keep/onefile
rm -rf $O; mkdir -p $O
cd /tank/projects/mcp-sandbox-public/tools/master-architect
node --expose-gc --cpu-prof --cpu-prof-dir=$O/prof /tank/projects/mcp-sandbox-public/scripts/prof_onefile_20261119.mjs \
  /fast/build/keep/scanprof/repo/ggml/src/ggml-vulkan/ggml-vulkan.cpp > $O/run.log 2>&1
python3 /tank/projects/mcp-sandbox-public/scripts/cpuprof_top.py $O/prof/*.cpuprofile 25 >> $O/run.log 2>&1
echo done >> $O/run.log
