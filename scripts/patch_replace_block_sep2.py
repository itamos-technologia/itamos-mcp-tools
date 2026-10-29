#!/usr/bin/env python3
# opReplaceBlock: the leading-separator duplicate happens at top level too (Python top-level inserts get the
# standard two-blank-line separator, while the gap in front of the old block stays): 5 blank lines instead of 2
# above a replaced top-level function. Drop the new block's leading separator for every replace_block.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "tools/master-architect/read_file.js"
s = p.read_text()
old = ("  // A nested insert brings a copy of the sibling spacing in front of the block; in the old block's place the\n"
       "  // spacing before it (the parent's header or the previous gap) already exists, so drop the duplicate.\n"
       "  const insId = ins.inserted && ins.inserted.id;\n"
       "  if (insId && ins.inserted.parent) {\n")
new = ("  // An insert brings its own leading separator (nested: a copy of the sibling spacing; top level: the\n"
       "  // language's standard blank lines). In the old block's place the spacing before it (the parent's header\n"
       "  // or the previous gap) already exists, so drop the duplicate.\n"
       "  const insId = ins.inserted && ins.inserted.id;\n"
       "  if (insId) {\n")
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
