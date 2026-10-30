#!/usr/bin/env python3
# Description: every change is validated and saved at once; level 2 (syntax + checks such as a linter) is the floor:
# if it is not reached nothing is saved. (Was: "a syntax error saves nothing", which undersold level 2.)
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
old = "  'Every change is checked and saved at once (a syntax error saves nothing: fix it and send it again). ' +\n"
new = ("  'Every change is validated and saved at once. If validation fails (level 1: syntax, level 2: checks such as a linter), ' +\n"
       "  'nothing is saved and the errors are shown: fix the content and send it again. ' +\n")
if new in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
