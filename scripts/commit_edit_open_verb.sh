#!/bin/bash
# Commit: edit as its own verb (open -> one change -> closed), read-only reads, segment lists as strings.
cd /tank/projects/mcp-sandbox-public
{
git add sandbox_tools/lib/edit_flow.js sandbox_tools/read_file.js scripts/patch_edit_open_verb.py scripts/commit_edit_open_verb.sh
git -c user.name="Konstantinos Karamperis" -c user.email="tcnbinas@gmail.com" commit -q -F - <<'EOF'
read_file: editing as its own verb (open, one change, closed); reading is only reading

- segment= reads are read only: the code plus "To change this code: read_file(path=..., edit=...)". No edit options,
  no rules attached; lists allowed (also a list sent as one string, '["e.f.17.15","e.f.17.17"]', as Ornith did).
- edit="X" alone opens X: its current code and the actions. edit="X" with an action runs only if X is open and the
  file unchanged. A save closes every open segment of that file (coordinates may have moved): a repeated
  delete/move can never hit the segment that moved into that coordinate. A rejected change keeps X open.
- An action on a segment that is not open: "X is not open... open it first" with the one call; nothing runs.
- No "read before edit" rule in the description, schema or messages; the description has READING and CHANGING CODE
  sections and a list example.
Tested: read-only single and list reads, action before opening (refused), open -> replace (saved, closed),
repeated delete after the save (refused), syntax error (rejected, still open) -> corrected retry (saved).
EOF
git log --oneline -1
} > /tank/projects/dotbench/od/edit_open_commit.log 2>&1
