#!/bin/bash
# git_share_sync.sh — refresh the bare mirrors the loopback git daemon (itamos-git-share.service) serves to the sandbox.
# The daemon never sees the real repos: only bare copies under /tank/projects/git-share/<random>/ (dir mode 700).
# The random path segment is defence in depth; the real gate is private_git_gate.js (allowlisted sandbox keys only).
#   wip mode : snapshot of the work tree incl. uncommitted changes via `git stash create` -> a commit OBJECT only, no
#              ref, no stash entry, branch and work tree untouched; pushed as refs/heads/wip-snapshot (bare HEAD).
#   head mode: the current HEAD commit as refs/heads/main.
# Untracked files are not included (git stash create skips them). Prints each clone URL.
set -euo pipefail
SHARE=/tank/projects/git-share
mkdir -p "$SHARE"; chmod 700 "$SHARE"
[ -f "$SHARE/.secret" ] || (umask 077; head -c 18 /dev/urandom | base64 | tr '+/' '-_' > "$SHARE/.secret")
S=$(cat "$SHARE/.secret"); BASE="$SHARE/$S"; mkdir -p "$BASE"
sync_repo() {
  local name=$1 src=$2 mode=$3 rev branch B="$BASE/$1.git"
  local G=(git -C "$src" -c user.name=git-share -c user.email=git-share@itamos.local)
  [ -d "$B" ] || git init -q --bare "$B"
  touch "$B/git-daemon-export-ok"
  if [ "$mode" = wip ]; then
    rev=$("${G[@]}" stash create "share snapshot $(date -Is)")
    [ -n "$rev" ] || rev=$(git -C "$src" rev-parse HEAD)          # clean tree: HEAD itself
    branch=wip-snapshot
  else
    rev=$(git -C "$src" rev-parse HEAD); branch=main
  fi
  # A shallow source can't push its history into a new repo ("shallow update not allowed"): share the same tree as
  # one parentless commit instead (a loose object in the source repo; no ref, branch or work tree is changed).
  if [ "$(git -C "$src" rev-parse --is-shallow-repository)" = true ]; then
    rev=$("${G[@]}" commit-tree "$rev^{tree}" -m "share snapshot of $(git -C "$src" rev-parse --short HEAD) + work tree, $(date -Is)")
  fi
  git -C "$src" push -q --force "$B" "$rev:refs/heads/$branch"
  git -C "$B" symbolic-ref HEAD "refs/heads/$branch"
  # The force push leaves the previous snapshot unreferenced in the bare mirror: prune it so syncs don't accumulate.
  # (Only the share copy. The source repo's own unreferenced snapshot objects are left to its normal git gc expiry.)
  git -C "$B" reflog expire --expire=now --all 2>/dev/null || true
  git -C "$B" gc -q --prune=now
  echo "$name: $branch $(git -C "$B" rev-parse --short HEAD) ($(git -C "$src" rev-parse --abbrev-ref HEAD) in $src) $(du -sh "$B" | cut -f1)  url: git://127.0.0.1:9418/$S/$name.git"
}
sync_repo tensile-src /tank/projects/tensile-gfx906-ints/tensile-src head
sync_repo llamacpp-gfx906-clean /tank/projects/llamacpp-gfx906-clean wip
