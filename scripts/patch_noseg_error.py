#!/usr/bin/env python3
# "No segment at address \"17.15.1\"" (a file-local address, no hint) -> full coordinate and the call that reads the
# code it belongs to. Ornith asked for e.f.17.15.1 (a function without parts), got the bare error, and then wrote
# its corrected call inside its reasoning, which ended the run.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/read_file.js"
s = p.read_text()
if "Nothing at ${full}" in s:
    print("already patched"); sys.exit(0)
old = ("    if (t.filePrefix) out = toProjectCoords(out, t.filePrefix);\n"
       "    return shimWrap(hidePaths(out, t.filePrefix));\n")
new = ("    if (t.filePrefix && out && typeof out.error === 'string') {\n"
       "      const m = out.error.match(/^No segment at address \"([\\d.]+)\"/);\n"
       "      if (m) {\n"
       "        let proj = '<project>';\n"
       "        try { const tg = resolveProjectTarget(args.path); if (tg && tg.kind === 'project') proj = tg.project.name; } catch { /* keep */ }\n"
       "        const full = `${t.filePrefix}.${m[1]}`;\n"
       "        const parent = full.replace(/\\.\\d+$/, '');\n"
       "        return shimWrap({\n"
       "          error: `Nothing at ${full}.`,\n"
       "          next: parent !== t.filePrefix\n"
       "            ? `${parent} has no part there: read it whole: read_file(path=\"${proj}\", segment=\"${parent}\")`\n"
       "            : `read_file(path=\"${proj}\", segment=\"${t.filePrefix}\") lists the parts of this file.`,\n"
       "        });\n"
       "      }\n"
       "    }\n"
       + old)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
