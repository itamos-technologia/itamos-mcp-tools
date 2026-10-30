#!/bin/bash
# Commit: edit by coordinate (no tokens shown), forgiving edit arguments, content cleaning. Log: od/edit_coord_commit.log
cd /tank/projects/mcp-sandbox-public
{
git add sandbox_tools/lib/edit_flow.js scripts/patch_edit_tokens_forgiving.py scripts/patch_edit_by_coordinate.py \
  scripts/patch_saved_wording.py scripts/commit_edit_by_coordinate.sh
git -c user.name="Konstantinos Karamperis" -c user.email="tcnbinas@gmail.com" commit -q -F - <<'EOF'
read_file: edit by coordinate (no tokens), forgiving edit calls, cleaned content

From Nemotron Nano 9B v2's failed WhatsApp-Chat-Exporter run (its edit never landed):
- Editing is by coordinate: 1) read_file(path="wce", segment="e.h.31.21.1"), 2) read_file(path="wce",
  edit="e.h.31.21.1", action="replace", content=...). The server records (project, coordinate) -> file hash for every
  displayed read: not read -> "read it first" with both calls spelled out; file changed since the read -> the stale
  answer with a fresh read; otherwise the edit runs as before. Nothing the model sees mentions tokens any more
  (one wrong character in a 120-char base64 token failed the edit). Short and old long tokens are still accepted.
- Forgiving arguments: {"action**: ": {"name": "replace", "content": ...}} -> action="replace", content=...; any key
  that merely contains "action" / "content"; the action name trimmed and lowercased.
- Content cleaning: [coordinate] labels copied from the read display (only labels of the edited file) are removed
  from every line, then common indentation; the answer says what was cleaned.
Replaying Nemotron's exact failing call now saves the fix.
EOF
git log --oneline -1
} > /tank/projects/dotbench/od/edit_coord_commit.log 2>&1
