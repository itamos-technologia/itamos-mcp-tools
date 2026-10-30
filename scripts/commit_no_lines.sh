#!/bin/bash
# Commit: no line numbers anywhere the model looks; safety sentence in the description.
cd /tank/projects/mcp-sandbox-public
{
git add sandbox_tools/read_file.js sandbox_tools/lib/edit_flow.js scripts/patch_no_lines_safety.py \
  scripts/patch_no_lines_at_all.py scripts/commit_no_lines.sh
git -c user.name="Konstantinos Karamperis" -c user.email="tcnbinas@gmail.com" commit -q -F - <<'EOF'
read_file: no line numbers anywhere; say that files cannot be broken

Ornith 1.5 9B looped for 6,000+ tokens without acting, reasoning in line numbers (a sed habit) and planning
defensively around breaking the file. Now:
- No line numbers in anything the model sees: file maps ("31  function contacts  [12 parts]"), segment reads,
  edit and save answers, and search results ("e.f.17.17  raise ValueError(...)", definitions "(definition)").
  The tool still uses line ranges internally (indentation); only the final answer drops them.
- The description says the safeguards exist: every change is validated before it is saved, a failing change saves
  nothing, undo reverts saved changes, so do not plan around mistakes: open the segment, send the change, read the
  answer. Every action uses coordinates.
EOF
git log --oneline -1
} > /tank/projects/dotbench/od/no_lines_commit.log 2>&1
