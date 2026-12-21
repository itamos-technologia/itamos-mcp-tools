#!/bin/bash
# Apply CHILD_GAPS_20261124 (backup first), then round-trip CSS/HTML/JS/Python files: the gpu-lab ones plus
# the sandbox's own UI page and a sample of other project files of each language.
set -u
P=/tank/projects/mcp-sandbox-public
cp --update=none "$P/tools/master-architect/lib/segmenter.js" "$P/tools/master-architect/lib/segmenter.js.bak-childgaps-20261124"
python3 /tank/projects/spm-gfx9/tools/exact_replace.py "$P/patches/segmenter_child_gaps_20261124.json"
node --check "$P/tools/master-architect/lib/segmenter.js" && echo "syntax ok"
cd "$P/tools-dev"
S=/fast/sandboxes/slot_001/gpu-lab
rt() { timeout 60 node test_roundtrip_20261124.mjs "$@" 2>&1 | grep -v "^   "; }
rt css $S/web/style.css $(locate -r '/tank/projects/.*\.css$' | grep -v -E 'node_modules|\.bak' | head -8)
rt html $S/web/index.html $P/ui/clone-progress.html $(locate -r '/tank/projects/.*\.html$' | grep -v -E 'node_modules|\.bak' | head -8)
rt javascript $S/web/app.js $P/sandbox_tools/git.js $P/private_git_gate.js
rt python $S/service/server.py $S/service/jobs.py $S/tools/spm_interp.py
