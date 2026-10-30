#!/bin/bash
# Apply the node-skeleton patch (re-runnable), syntax-check the three files. Log: dotbench/od/node_skeleton_apply.log
cd /tank/projects/mcp-sandbox-public
{
python3 scripts/fix_patch_node_skeleton.py
python3 scripts/patch_node_skeleton.py
for f in tools/master-architect/lib/project_view.js sandbox_tools/read_file.js sandbox_tools/lib/edit_flow.js; do
  node --check $f && echo "syntax OK $f" || echo "SYNTAX FAIL $f"
done
git diff --stat
} > /tank/projects/dotbench/od/node_skeleton_apply.log 2>&1
