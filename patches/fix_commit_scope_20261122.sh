#!/bin/bash
# Commit 2ca0876 picked up a rename (sandbox_tools/git.js -> sandbox_tools/lib/git_engine.js) that was already staged
# from earlier work. Remove it from the commit (amend) and restore the index exactly as it was before: git.js
# deleted, lib/git_engine.js added with the same blob. Working tree untouched.
set -u -o pipefail
cd /tank/projects/mcp-sandbox-public
[ "$(git log -1 --format=%h)" = "2ca0876" ] || { echo "HEAD is not 2ca0876 - abort"; exit 1; }
BLOB=$(git rev-parse 2ca0876:sandbox_tools/lib/git_engine.js) || exit 1
MODE=$(git ls-tree 2ca0876 sandbox_tools/lib/git_engine.js | awk '{print $1}')
git reset -q HEAD~1 -- sandbox_tools/git.js sandbox_tools/lib/git_engine.js || exit 1   # index: as in the parent
git commit -q --amend --no-edit || exit 1
echo "amended: $(git log --oneline -1)"
git show --stat --oneline HEAD | grep -c git_engine | sed 's/^/rename lines in commit: /'
# restore the earlier staging of the rename
git rm -q --cached sandbox_tools/git.js || exit 1
git update-index --add --cacheinfo "$MODE,$BLOB,sandbox_tools/lib/git_engine.js" || exit 1
echo "== index now (rename staged again, as before):"
git status --short -- sandbox_tools/git.js sandbox_tools/lib/git_engine.js
git show --stat --oneline HEAD | tail -3
