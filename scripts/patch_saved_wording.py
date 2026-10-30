#!/usr/bin/env python3
# Save confirmation without the word "token" (editing is by coordinate now).
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
old = "out.next = `Saved. This token is now used up: read again before the next edit, e.g. ${exRead(p, '<address from now>')}`;"
new = ("out.next = `Saved. Read again before the next edit of this file (addresses may have moved), "
       "e.g. ${exRead(p, '<address from now>')}`;")
if new in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
