#!/usr/bin/env python3
# Opened block note: "read that part and edit it" -> open that part with edit="<its address>".
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
old = "To change one part only, read that part and edit it."
new = "To change one part only, open that part: edit=\"<its address>\"."
if new in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
