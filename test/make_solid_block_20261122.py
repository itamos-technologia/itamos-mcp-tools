#!/usr/bin/env python3
# Live test input: ~30k characters of llama.cpp's server README as ONE solid block (every line break -> space,
# code fences dropped), written over the sandbox placeholder file. No blank line or heading to split on.
import re
src = open('/tank/projects/llamacpp-gfx900/tools/server/README.md').read()[:30000]
src = re.sub(r'```[a-z]*', ' ', src)
block = re.sub(r'\s+', ' ', src).strip()
dst = '/fast/sandboxes/slot_001/notes/solid_block.txt'
open(dst, 'w').write(block + '\n')
print(dst, len(block), 'chars,', block.count('\n'), 'line breaks inside')
