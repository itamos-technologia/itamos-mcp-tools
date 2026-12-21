#!/usr/bin/env bash
# E10 clean version (single path, no extra conflicts): restore extra_conflicts.json to the committed
# state (only if today's two using_declaration entries are the sole difference), then rebuild and
# verify exactly like before: E10 alone on the corpus, all three plus grammars (build_all2.sh),
# the Tensile header, and the segmenter suite. Fails loudly if a new conflict is needed again.
set -euo pipefail
R=/tank/projects/mcp-sandbox-public
P=$R/grammars/plus
cd $R
echo "=== 1. extra_conflicts.json back to the committed state"
git show HEAD:grammars/plus/extra_conflicts.json > /tmp/extra_conflicts.HEAD.json
node -e '
const fs = require("fs");
const now = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).map(c => JSON.stringify(c));
const head = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).map(c => JSON.stringify(c));
const added = now.filter(c => !head.includes(c)), removed = head.filter(c => !now.includes(c));
console.log("added since HEAD:", added, " removed since HEAD:", removed);
const ok = removed.length === 0 && added.length > 0 && added.every(c => c.includes("using_declaration"));
if (!ok) { console.error("REFUSING: the difference is not just the using_declaration entries"); process.exit(1); }
' $P/extra_conflicts.json /tmp/extra_conflicts.HEAD.json
cp $P/extra_conflicts.json $P/extra_conflicts.json.bak-e10-20261121
cp /tmp/extra_conflicts.HEAD.json $P/extra_conflicts.json
git diff --stat -- grammars/plus/extra_conflicts.json; echo "(no diff line above = identical to HEAD)"

echo "=== 2. E10 alone vs stock on the corpus"
cd $P
PLUS_GROUPS=E10 bash bisect_groups.sh 2>&1 | tee /tmp/e10_bisect.log
if grep -q "adding conflict" /tmp/e10_bisect.log; then echo "FAIL: E10 still needs a conflict"; exit 1; fi

echo "=== 3. all three plus grammars, default groups (E1-E3, E5-E10)"
bash build_all2.sh 2>&1 | tee /tmp/e10_build_all.log
if grep -q "adding conflict" /tmp/e10_build_all.log; then echo "FAIL: full build needed a new conflict"; exit 1; fi
cd $R
echo "conflicts mentioning using_declaration now: $(grep -o 'using_declaration' grammars/plus/extra_conflicts.json | wc -l)"
git diff --stat -- grammars/plus/extra_conflicts.json; echo "(no diff line above = identical to HEAD)"

echo "=== 4. the Tensile header with stock / live plus"
F=/tank/projects/tensile-gfx906-ints/tensile-src/Tensile/Source/client/include/DataInitialization.hpp
node $P/check_file_errors.mjs tree-sitter-cpp $F | head -1
node $P/check_file_errors.mjs tree-sitter-cpp-plus $F
node $P/check_file_errors.mjs tree-sitter-cuda-plus $F | head -1
node $P/check_file_errors.mjs tree-sitter-metal-plus $F | head -1

echo "=== 5. segmenter suite (routing through dialect_grammars)"
node scripts/test_branch_segments_20261121.mjs 2>&1 | grep -E "segments,|INVARIANT|FAIL|RESULT"
echo E10_CLEAN_DONE
