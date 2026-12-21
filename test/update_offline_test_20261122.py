#!/usr/bin/env python3
# Offline test: run with the Qwen3 text-meaning knobs, and load better-sqlite3 from the architect's node_modules.
D = '/tank/projects/mcp-sandbox-public/test/'
p = D + 'run_text_index_offline_20261122.sh'; s = open(p).read()
old = 'ITAMOS_POINTERS=embed ITAMOS_SUMMARIZER_URL='
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, 'ITAMOS_POINTERS=embed ITAMOS_TEXT_MEANING_ABS=0.55 ITAMOS_TEXT_MEANING_MIN=0.45 ITAMOS_SUMMARIZER_URL='))
p = D + 'text_index_offline_20261122.mjs'; s = open(p).read()
old = "const Database = (await import('better-sqlite3')).default;"
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, "const Database = (await import('../tools/master-architect/node_modules/better-sqlite3/lib/index.js')).default;"))
print('test updated')
