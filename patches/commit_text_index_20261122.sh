#!/bin/bash
# Stage only the text-index work (see stage_text_index_only_20261122.sh), syntax-check the STAGED versions of the
# JS files, then commit. The other uncommitted work in the tree is left untouched.
set -u -o pipefail
cd /tank/projects/mcp-sandbox-public
bash patches/stage_text_index_only_20261122.sh apply || exit 1
T=$(mktemp -d)
for f in tools/master-architect/read_file.js tools/master-architect/lib/segmenter.js sandbox_tools/read_file.js \
         tools/web-skeleton/web_skeleton.js tools/master-architect/lib/text_index.js; do
  git show ":$f" > "$T/check.mjs" && node --check "$T/check.mjs" || { echo "STAGED VERSION FAILS SYNTAX: $f"; rm -rf "$T"; exit 1; }
done
rm -rf "$T"
echo "staged versions: syntax ok"
git commit -q -F - <<'EOF'
Text index: embedder titles, sentence-end splits and meaning search for text files

read_file (plain text, markdown):
- titles of text segments from the embedder (the segment's central sentence), cached by
  text hash in the slot's architect DB together with the segment vectors; lazy, on first
  read or search; one embedder call per segment gives both (lib/text_index.js)
- project search: word hits plus meaning hits in text files ("(meaning)", "(+ meaning)")
- a chunk over the embedder's limit (a solid block with no blank line or heading) is cut
  into adjacent segments at sentence ends (code blocks at line ends), each one embedding;
  tokens estimated per character class (calibrated on the Qwen3 tokenizer)
- a line over 200 characters is never a heading
- every segment with a word gets its own vector (only "---"-like separators do not)

web_skeleton:
- page cache (skeleton, sections, vectors) in the slot's architect DB (web_pages) instead
  of .web_cache JSON files; still wiped with the slot; up to WEB_SKELETON_SLOT_PAGES (50)
- meaning-hit selection shared with read_file (pickMeaningMatches, rule unchanged)

Deploy: systemd drop-in zz-text-index-20261122.conf (ITAMOS_POINTERS=embed, text meaning
thresholds for Qwen3, summarizer off). Tests: test/text_index_offline_20261122.mjs,
tools/master-architect/test/text_split_test_20261122.mjs.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Sfrsaxs1Z56mUXWiABjKGC
EOF
echo "== committed:"; git log --oneline -1; git show --stat --oneline HEAD | tail -22
echo "== left unstaged/untracked (other work): $(git status --short | wc -l) entries"
