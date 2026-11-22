#!/usr/bin/env python3
# Text segmenter: a line longer than 200 characters is never a heading. Before, a solid block starting with "# "
# was a 'heading' whose name was the whole block (30k characters -> a 7650-token file map; found in the live test).
# detectTitle() returns null for such a line, and the kind rules for '#' headings and numbered sections check the
# length too, so the chunk is a paragraph and gets a title like any other.
import shutil, sys
P = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib/segmenter.js'
src = open(P).read()
pairs = [
    ('''  function detectTitle(text) {
    const trimmed = text.trim();''',
     '''  // A heading is a short line: a longer one (a solid block that starts with "# ") is a paragraph.
  const HEADING_MAX = 200;
  function detectTitle(text) {
    const trimmed = text.trim();
    if (trimmed.length > HEADING_MAX) return null;'''),
    ('''    if (/^#{1,6}\\s/.test(trimFirst)) kind = 'heading';''',
     '''    if (/^#{1,6}\\s/.test(trimFirst) && trimFirst.length <= HEADING_MAX) kind = 'heading';'''),
    ('''    else if (/^[\\d.]+\\s/.test(trimFirst)) kind = 'section';''',
     '''    else if (/^[\\d.]+\\s/.test(trimFirst) && trimFirst.length <= HEADING_MAX) kind = 'section';'''),
]
for old, new in pairs:
    n = src.count(old)
    if n != 1:
        sys.exit(f'pattern found {n} times, expected 1:\n{old[:160]}')
    src = src.replace(old, new)
shutil.copy2(P, P + '.bak-headingcap-20261122')
open(P, 'w').write(src)
print('patched segmenter.js')
