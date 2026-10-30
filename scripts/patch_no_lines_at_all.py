#!/usr/bin/env python3
# No line numbers anywhere the model looks, search results included: hits are "<coordinate>  <code>", definitions
# "<coordinate>  <kind name>  (definition)". stripLines also drops a "line" field, and no longer skips search results.
import sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
def rep(text, old, new, where, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", where, text.count(old), repr(old[:100])); sys.exit(1)
    return text.replace(old, new)

rf = root / "sandbox_tools/read_file.js"
t = rf.read_text()
if "(definition)`" in t:
    print("read_file.js already patched")
else:
    t = rep(t, "        defs.push(`${f.address}.${mm[1]}  ${mm[2]}  (definition, lines ${mm[3]}-${mm[4]})`);\n",
            "        defs.push(`${f.address}.${mm[1]}  ${mm[2]}  (definition)`);\n", rf)
    t = rep(t, "        uses.push(`${c.address ? `${f.address}.${c.address}` : f.address}  line ${c.line}: ${c.code}`);\n",
            "        uses.push(`${c.address ? `${f.address}.${c.address}` : f.address}  ${c.code}`);\n", rf)
    t = rep(t, "        if (l.toLowerCase().includes(q)) uses.push(`${f.address}  line ${i + 1}: ${l.trim().slice(0, 160)}`);\n",
            "        if (l.toLowerCase().includes(q)) uses.push(`${f.address}  ${l.trim().slice(0, 160)}`);\n", rf)
    t = rep(t, "definitions and of the lines containing it (with line numbers). Use it for a function, an error message, a field or a table name.');\n",
            "definitions and of the code containing it. Use it for a function, an error message, a field or a table name.');\n", rf)
    rf.write_text(t)
    print("patched", rf)

ef = root / "sandbox_tools/lib/edit_flow.js"
u = ef.read_text()
if "search results too" in u:
    print("edit_flow.js already patched")
else:
    u = rep(u, "  if (!obj || typeof obj !== 'object' || obj.search !== undefined) return res;   // search keeps \"line N\"\n",
            "  if (!obj || typeof obj !== 'object') return res;   // search results too: no line numbers anywhere\n", ef)
    u = rep(u, "        if (k === 'lines' || k === 'line_count' || k === 'start_line' || k === 'end_line') continue;\n",
            "        if (k === 'lines' || k === 'line' || k === 'line_count' || k === 'start_line' || k === 'end_line') continue;\n", ef)
    u = rep(u, "file nodes with the coordinates of definitions and of the lines containing it (with line numbers). ' +\n",
            "file nodes with the coordinates of definitions and of the code containing it. ' +\n", ef)
    u = rep(u, "  'Every action uses coordinates; line numbers appear only in search results, to match a bug report or stack trace to a coordinate. ' +\n",
            "  'Every action uses coordinates. ' +\n", ef)
    ef.write_text(u)
    print("patched", ef)
