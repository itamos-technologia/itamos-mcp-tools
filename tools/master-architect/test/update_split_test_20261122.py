#!/usr/bin/env python3
# Split test: also report the smallest part (a split must not waste the budget) and real tokens per part.
P = '/tank/projects/mcp-sandbox-public/tools/master-architect/test/text_split_test_20261122.mjs'
s = open(P).read()
old = '''  let maxTok = 0;
  for (const s of parts) {
    const t = content.slice(s.startByte, s.endByte);
    const n = await tok(t); maxTok = Math.max(maxTok, n);
    if (n > 1800) issues.push(`part over limit: ${n} tokens`);
  }'''
new = '''  let maxTok = 0, minSplit = Infinity;
  const toks = [];
  for (const s of parts) {
    const t = content.slice(s.startByte, s.endByte);
    const n = await tok(t); maxTok = Math.max(maxTok, n); toks.push(n);
    if (n > 1800) issues.push(`part over limit: ${n} tokens`);
  }
  // parts of a split (adjacent, no gap): all but the last should use most of the budget
  for (let i = 0; i + 1 < parts.length; i++) if (parts[i].endByte === parts[i + 1].startByte) minSplit = Math.min(minSplit, toks[i]);
  console.log(`   real tokens per part: ${toks.join(' ')}   smallest non-final split part: ${minSplit}`);'''
assert s.count(old) == 1
open(P, 'w').write(s.replace(old, new))
print('test updated')
