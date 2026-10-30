#!/bin/bash
# Commit: project-wide search; "<project>/<coordinate>" path answer.
cd /tank/projects/mcp-sandbox-public
{
git add sandbox_tools/read_file.js sandbox_tools/lib/edit_flow.js scripts/patch_project_search.py \
  scripts/patch_search_project_only.py scripts/commit_project_search.sh
git -c user.name="Konstantinos Karamperis" -c user.email="tcnbinas@gmail.com" commit -q -F - <<'EOF'
read_file: search is project-wide, without opening anything

read_file(path=<project>, search="<word>") finds the word in every file: each file node with the coordinates of
definitions (functions, classes, methods, declared names, with their lines) and of the lines containing it (with
line numbers, since bug reports and stack traces quote lines). Files without the word are skipped by a quick text
check; 8 hits per file and 60 in total. Always the whole project, also when a segment is passed along; a call
statement is not labelled a definition, and a definition's first line is not repeated as a line hit.
A path "<project>/<coordinate>" (Ornith sent path="wce/e.h", segment="31") now answers with the exact call:
read_file(path="wce", segment="e.h.31").
EOF
git log --oneline -1
} > /tank/projects/dotbench/od/project_search_commit.log 2>&1
