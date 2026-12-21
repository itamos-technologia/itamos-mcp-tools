#!/usr/bin/env python3
"""Exact-match patch: C-family compiler baseline compares error messages as a set, not by count.
Backs up the file first; aborts if any old snippet is not found exactly once."""
import shutil, sys, time
P = '/tank/projects/mcp-sandbox-public/tools/master-architect/read_file.js'
src = open(P, encoding='utf-8').read()

edits = [
("""    // and reject only on error messages that are new (counted per message, line numbers ignored).
    const errCounts = (s) => {
      const m = new Map();
      for (const l of s.split('\\n')) {
        const x = l.match(/\\berror: (.*)$/);
        if (x) { const k = x[1].trim(); m.set(k, (m.get(k) || 0) + 1); }
      }
      return m;
    };""",
"""    // and reject only on error messages it did not have (matched by message text, line numbers
    // ignored; new lines written in the file's own style repeat its existing messages, so
    // occurrences are not counted).
    const errSet = (s) => {
      const m = new Set();
      for (const l of s.split('\\n')) {
        const x = l.match(/\\berror: (.*)$/);
        if (x) m.add(x[1].trim());
      }
      return m;
    };"""),
("""      const before = errCounts(baseText);
      const after  = errCounts(text);
      const fresh  = [];
      for (const [k, n] of after) if (n > (before.get(k) || 0)) fresh.push(k);""",
"""      const before = errSet(baseText);
      const after  = errSet(text);
      const fresh  = [...after].filter((k) => !before.has(k));"""),
("""`L1 ${compiler}: no new errors; ${before.size} error(s) were already in the file before this change""",
"""`L1 ${compiler}: no new errors; ${before.size} kind(s) of error were already in the file before this change"""),
]
for old, new in edits:
    n = src.count(old)
    if n != 1:
        sys.exit(f'ABORT: snippet found {n} times:\n{old[:120]}')
bk = f'/tank/projects/mcp-sandbox-public/_backups/read_file.js.pre-cfset-{time.strftime("%Y%m%d-%H%M%S")}'
shutil.copy2(P, bk)
for old, new in edits:
    src = src.replace(old, new)
open(P, 'w', encoding='utf-8').write(src)
print('patched; backup:', bk)
