#!/bin/bash
# Apply the GIT_PUSH_20261124 patches (owner-only git push to the private share). Backups first; syntax check after.
set -eu
P=/tank/projects/mcp-sandbox-public
for f in sandbox_tools/lib/git_engine.js sandbox_tools/git.js private_git_gate.js ui/clone-progress.html; do
  cp --update=none "$P/$f" "$P/$f.bak-gitpush-20261124"
done
for s in engine wrapper gate card; do
  python3 /tank/projects/spm-gfx9/tools/exact_replace.py "$P/patches/git_push_20261124_$s.json"
done
for f in sandbox_tools/lib/git_engine.js sandbox_tools/git.js private_git_gate.js; do
  node --check "$P/$f" && echo "syntax ok: $f"
done
