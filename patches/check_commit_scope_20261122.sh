#!/bin/bash
# Did the files touched by the text-index work already have uncommitted changes before it? Compare each file's
# pre-change backup (first backup of 22 Nov) with HEAD. Read-only.
cd /tank/projects/mcp-sandbox-public
check() {   # file  first-backup
  if git cat-file -e HEAD:"$1" 2>/dev/null; then
    if git show HEAD:"$1" | cmp -s - "$2"; then echo "clean before my edits: $1"
    else echo "HAD OTHER UNCOMMITTED CHANGES: $1 ($(git show HEAD:"$1" | diff - "$2" | grep -c '^[<>]') changed lines)"; fi
  else echo "not in HEAD: $1"; fi
}
check tools/master-architect/read_file.js tools/master-architect/read_file.js.bak-textindex-20261122
check sandbox_tools/read_file.js sandbox_tools/read_file.js.bak-textindex-20261122
check tools/web-skeleton/web_skeleton.js tools/web-skeleton/web_skeleton.js.bak-textindex-20261122
check tools/master-architect/lib/segmenter.js tools/master-architect/lib/segmenter.js.bak-textsplit-20261122
git ls-files --error-unmatch tools/master-architect/lib/text_index.js 2>/dev/null && echo "text_index.js tracked" || echo "text_index.js new (untracked)"
git check-ignore -v tools/master-architect/lib/text_index.js tools/master-architect/test/text_split_test_20261122.mjs deploy/zz-text-index-20261122.conf 2>/dev/null || echo "(none of the new files ignored)"
