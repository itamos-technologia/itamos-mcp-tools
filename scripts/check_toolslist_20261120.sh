#!/bin/bash
# Dump the local tools/list (size and the git tool entry) to compare with what claude.ai receives.
OUT=/fast/build/keep/check_toolslist.out
curl -s -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' http://localhost:4200/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' > /fast/build/keep/toolslist.json
{
  echo "bytes: $(wc -c < /fast/build/keep/toolslist.json)"
  python3 -c "
import json
d=json.load(open('/fast/build/keep/toolslist.json'))
for t in d['result']['tools']:
    print(t['name'], 'meta=' + json.dumps(t.get('_meta')), 'keys=' + ','.join(t.keys()))
"
} > $OUT 2>&1
echo END >> $OUT
