#!/bin/bash
# Checks the clone progress widget wiring on the local endpoint (tools/list _meta, resources/read).
OUT=/fast/build/keep/check_widget.out
: > $OUT
call() { curl -s -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' http://localhost:4200/mcp -d "$1"; }
echo "== tools/list (git) ==" >> $OUT
call '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | python3 -c "
import sys,json
raw=sys.stdin.read()
try:
  d=json.loads(raw); print([(t['name'],t.get('_meta')) for t in d['result']['tools'] if t['name']=='git'])
except Exception as e: print('RAW', raw[:400])" >> $OUT 2>&1
echo "== resources/list ==" >> $OUT
call '{"jsonrpc":"2.0","id":2,"method":"resources/list"}' | head -c 600 >> $OUT; echo >> $OUT
echo "== resources/read ==" >> $OUT
call '{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"ui://itamos-sandbox/clone-progress.html"}}' | python3 -c "
import sys,json
raw=sys.stdin.read()
try:
  c=json.loads(raw)['result']['contents'][0]; print(c['mimeType'],len(c['text']),c.get('_meta'))
except Exception as e: print('RAW', raw[:400])" >> $OUT 2>&1
echo END >> $OUT
