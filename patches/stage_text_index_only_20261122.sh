#!/bin/bash
# Stage ONLY the text-index changes for commit. For the two files that already carried other uncommitted work
# (architect read_file.js, segmenter.js) the staged version is HEAD + (my pre-change backup -> current) diff, so the
# other work stays unstaged in the working tree. MODE=check: dry run only.
set -u -o pipefail
cd /tank/projects/mcp-sandbox-public
MODE=${1:-check}
T=$(mktemp -d)
ok=1
for pair in "tools/master-architect/read_file.js:tools/master-architect/read_file.js.bak-textindex-20261122" \
            "tools/master-architect/lib/segmenter.js:tools/master-architect/lib/segmenter.js.bak-textsplit-20261122"; do
  f=${pair%%:*}; b=${pair#*:}
  diff -u --label "a/$f" --label "b/$f" "$b" "$f" > "$T/$(basename $f).patch"
  if git apply --cached --check "$T/$(basename $f).patch" 2>"$T/err"; then echo "applies on HEAD: $f ($(grep -c '^@@' "$T/$(basename $f).patch") hunks)"
  else echo "DOES NOT APPLY on HEAD: $f"; cat "$T/err"; ok=0; fi
done
[ $ok = 1 ] || exit 1
NEW="tools/master-architect/lib/text_index.js
tools/master-architect/test/text_split_test_20261122.mjs
tools/master-architect/test/text_index_debug_20261122.mjs
tools/master-architect/test/check_slot_db_20261122.mjs
test/text_index_offline_20261122.mjs
test/run_text_index_offline_20261122.sh
deploy/zz-text-index-20261122.conf
deploy/restart_text_index_20261122.sh
patches/text_index_wire_20261122.py
patches/text_index_fix1_20261122.py
patches/text_split_long_20261122.py
patches/text_split_estimate_20261122.py
patches/text_split_estimate_digits_20261122.py
patches/text_heading_cap_20261122.py"
CLEAN="sandbox_tools/read_file.js tools/web-skeleton/web_skeleton.js"
for f in $NEW $CLEAN; do [ -f "$f" ] || { echo "missing: $f"; exit 1; }; done
if [ "$MODE" = apply ]; then
  git apply --cached "$T/read_file.js.patch" && git apply --cached "$T/segmenter.js.patch" || exit 1
  git add $CLEAN $NEW || exit 1
  echo "== staged:"; git diff --cached --stat
  echo "== still unstaged in the two shared files (other work, left alone):"
  git diff --stat -- tools/master-architect/read_file.js tools/master-architect/lib/segmenter.js
fi
rm -rf "$T"
