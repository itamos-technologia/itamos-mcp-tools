#!/bin/bash
# SKELETON_REUSE_20261124 on the sandbox web_skeleton: test before (expect the re-embed), apply, syntax, test after.
set -u
S=/tank/projects/mcp-sandbox-public/tools/web-skeleton/web_skeleton.js
cd /tank/projects/mcp-sandbox-public/tools-dev
echo "== before"; timeout 120 node test_skeleton_reuse_20261124.mjs 2>&1 | grep -v "^\[WebSkeleton\] Chrome exited" | tail -7
cp --update=none "$S" "$S.bak-reuse-20261124"
python3 /tank/projects/spm-gfx9/tools/exact_replace.py /tank/projects/mcp-sandbox-public/patches/skeleton_reuse_20261124.json
node --check "$S" && echo "syntax ok"
echo "== after"; timeout 120 node test_skeleton_reuse_20261124.mjs 2>&1 | tail -8
