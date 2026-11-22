#!/usr/bin/env python3
# Token estimate: the Qwen3 tokenizer splits numbers into single digits (value_123 = value _ 1 2 3), so digits and
# '_' count 1 token each; only runs of ASCII letters count ceil(length / 5). (Code parts were 1840 > 1800.)
import shutil, sys
P = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib/segmenter.js'
src = open(P).read()
pairs = [
    ('''// (measured with the Qwen3 tokenizer): ASCII words ~1 token per 5 letters, ASCII symbols 1 each (code), non-ASCII''',
     '''// (measured with the Qwen3 tokenizer): ASCII letter runs ~1 token per 5 letters, digits and ASCII symbols 1 each
// (numbers are split into single digits; code is mostly symbols), non-ASCII'''),
    ('''  for (const m of s.matchAll(/[A-Za-z0-9_]+|[!-/:-@[-`{-~]|[^\\x00-\\x7F\\s]/g)) {
    const w = m[0];
    if (w.charCodeAt(0) > 0x7f) t += 1.1;
    else if (w.length === 1 && !/[A-Za-z0-9_]/.test(w)) t += 1;
    else t += Math.ceil(w.length / 5);
  }''',
     '''  for (const m of s.matchAll(/[A-Za-z]+|[0-9]|[!-/:-@[-`{-~]|[^\\x00-\\x7F\\s]/g)) {
    const w = m[0];
    if (w.charCodeAt(0) > 0x7f) t += 1.1;          // non-ASCII letter
    else if (/[A-Za-z]/.test(w)) t += Math.ceil(w.length / 5);   // ASCII letter run
    else t += 1;                                     // digit, '_' or other ASCII symbol
  }'''),
]
for old, new in pairs:
    n = src.count(old)
    if n != 1:
        sys.exit(f'pattern found {n} times, expected 1:\n{old[:160]}')
    src = src.replace(old, new)
shutil.copy2(P, P + '.bak-textsplit-digits-20261122')
open(P, 'w').write(src)
print('patched segmenter.js')
