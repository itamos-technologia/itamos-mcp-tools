#!/usr/bin/env python3
# Hide the engine's internal segment key ("id": "seg_734fe92c20") from everything the model sees: Ornith used it as
# the edit handle. The coordinate is the only handle. (One filter covers reads and edit answers.)
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
old = "        if (k === 'lines' || k === 'line' || k === 'line_count' || k === 'start_line' || k === 'end_line') continue;\n"
new = (old + "        if (k === 'id' && typeof x === 'string' && /^seg_/.test(x)) continue;   // internal segment key, not a handle\n")
if "internal segment key, not a handle" in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
