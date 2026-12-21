#!/bin/bash
# Round-trip the gpu-lab files through the segmenter with string offsets (as the editor) and byte offsets.
cd /tank/projects/mcp-sandbox-public/tools-dev
python3 /tank/projects/spm-gfx9/tools/exact_replace.py test_roundtrip_20261124_str.json
S=/fast/sandboxes/slot_001/gpu-lab
for m in str bytes; do
  echo "== offsets as $m"
  for x in "css web/style.css" "javascript web/app.js" "html web/index.html" "python service/server.py"; do
    set -- $x; MODE=$m timeout 60 node test_roundtrip_20261124.mjs $1 $S/$2 2>&1 | head -1
  done
done
echo "== lines with non-ASCII characters"
grep -c -P '[^\x00-\x7F]' $S/web/style.css $S/web/app.js $S/web/index.html $S/service/server.py
