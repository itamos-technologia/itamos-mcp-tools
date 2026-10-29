#!/usr/bin/env python3
# opReplaceBlock: a nested insert prefixes the new block with a copy of the sibling spacing (newline + indent).
# Taking the old block's place, the spacing in front of that place (the parent's header or the gap before it)
# already exists, so the copy left a whitespace-only line above the new block. Drop it. Top-level inserts add
# no prefix and are left alone.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "tools/master-architect/read_file.js"
s = p.read_text()
old = ("  const entries = buffer.editStack.splice(before);\n"
       "  const last = entries[entries.length - 1];\n"
       "  buffer.editStack.push({ ts: last.ts, kind: 'compound', segId: last.segId, entries });\n")
new = ("  // A nested insert brings a copy of the sibling spacing in front of the block; in the old block's place the\n"
       "  // spacing before it (the parent's header or the previous gap) already exists, so drop the duplicate.\n"
       "  const insId = ins.inserted && ins.inserted.id;\n"
       "  if (insId && ins.inserted.parent) {\n"
       "    const t = buffer.segmentText.get(insId) || '';\n"
       "    buffer.segmentText.set(insId, t.replace(/^\\n+[ \\t]*/, ''));\n"
       "  }\n" + old)
if "drop the duplicate" in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
