#!/usr/bin/env python3
# The hint under a plain read names what opening offers, so a model that wants to ADD code (e.g. an import after
# "import shutil") sees that inserting goes through the same door.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
old = "  out.next = `To change this code: ${exOpen(shownPath(ctx, jailedPath), coord)}`;\n"
new = "  out.next = `To replace it, insert code before/after it, move or delete it, open it: ${exOpen(shownPath(ctx, jailedPath), coord)}`;\n"
if new in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
