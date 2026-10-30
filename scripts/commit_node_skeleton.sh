#!/bin/bash
# Commit the node-skeleton / no-paths change of the sandbox read_file. Log: dotbench/od/node_skeleton_commit.log
cd /tank/projects/mcp-sandbox-public
{
git add tools/master-architect/lib/project_view.js sandbox_tools/read_file.js sandbox_tools/lib/edit_flow.js \
  scripts/patch_node_skeleton.py scripts/fix_patch_node_skeleton.py scripts/apply_node_skeleton.sh \
  scripts/patch_notfound_relative.py scripts/commit_node_skeleton.sh
git -c user.name="Konstantinos Karamperis" -c user.email="tcnbinas@gmail.com" commit -q -F - <<'EOF'
read_file: project skeleton as a graph of file nodes; no file-system paths reach the model

read_file(path=<project>) now returns one node per code file: coordinate, file name (language, lines),
-> the files it uses, <- the files that use it, ext: databases / servers / programs it talks to; entry points;
docs, configs and images under "other". No folders and no paths. Addressing a node (segment=<file coordinate>)
shows the file skeleton as before. Very large projects get an overview by coordinate group and a search.

No path reaches the model anywhere: read results name files as "<coordinate> <name>" (e.g. "e.h ios_handler.py"),
so do edit and undo results; the project list has no folders; the schema says path = a project name and the
descriptions explain the node graph. A path that is not a project gets an answer pointing to the right call:
a coordinate sent as path ("e.h") or a path ending in a project file name ("e/ios_handler.py") ->
read_file(path="wce", segment="e.h") (ios_handler.py). Prompted by Nemotron Nano 9B v2 passing "e.h" and
"e/ios_handler.py" as paths in the WhatsApp-Chat-Exporter benchmark.
EOF
git log --oneline -1
} > /tank/projects/dotbench/od/node_skeleton_commit.log 2>&1
