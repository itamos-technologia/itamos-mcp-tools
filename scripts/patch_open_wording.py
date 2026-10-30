#!/usr/bin/env python3
# One wording everywhere: changing code = open with edit="<coordinate>", then send the action. No text a model can
# see says that reading unlocks editing (the opened-segment note, the old-parameter error, undo, save/reject texts
# of the edit core, the inner description, the git description).
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
def rep(text, old, new, where, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", where, text.count(old), repr(old[:100])); sys.exit(1)
    return text.replace(old, new)

ef = root / "sandbox_tools/lib/edit_flow.js"
s = ef.read_text()
if "can also be opened on its own" in s:
    print("edit_flow.js already patched")
else:
    # opened segment (addEditBlock): replace the engine note that suggests reading unlocks editing
    m = re.search(r"  if \(typeof out\.note === 'string'\) out\.note = out\.note\.replace\([^\n]*whole block\.'\);\n", s)
    if not m:
        print("ERROR addEditBlock note anchor"); sys.exit(1)
    s = s[:m.end()] + ("  if (typeof out.note === 'string') out.note = out.note.replace(/ Every part is now readable and editable by its address\\./, "
                       "' Each part can also be opened on its own: edit=\"<its address>\".');\n") + s[m.end():]
    # old-parameter error
    s = rep(s, "Editing takes two calls: read the segment, then edit it with the token from that read.`,",
            "Changing code takes two calls: open the segment with edit=\"<coordinate>\", then send the action.`,", ef)
    ef.write_text(s)
    print("patched", ef)

rf = root / "sandbox_tools/read_file.js"
t = rf.read_text()
if "Open a segment with edit" in t:
    print("read_file.js already patched")
else:
    t = rep(t, "      next: `The file is unchanged and the target is still unlocked. Fix the content and send the ${action.split(' ')[0]} again.`,\n",
            "      next: `The file is unchanged and the segment is still open. Fix the content and send the ${action.split(' ')[0]} again.`,\n", rf)
    t = rep(t, "    next: `Read again before the next edit: read_file(path=\"${shownPath}\", segment=\"<address from now>\")`,\n",
            "    next: `Saved. Open a segment with edit=\"<coordinate>\" for the next change: read_file(path=\"${shownPath}\", edit=\"<coordinate from now>\")`,\n", rf)
    t = rep(t, "    next: undone.length ? 'Read again before the next edit.' : 'Nothing was changed.',\n",
            "    next: undone.length ? 'Reverted. Open a segment with edit=\"<coordinate>\" for the next change.' : 'Nothing was changed.',\n", rf)
    t = rep(t, "  'Editing: use the same path and coordinate you read with, and only change segments you have read since the last change. ' +\n",
            "  'Changing code: open the segment with edit=\"<coordinate>\", then send the action. ' +\n", rf)
    t = rep(t, "shows the new coordinates of that area. Read again before the next edit. ' +\n",
            "shows the new coordinates of that area. Open a segment again for the next change. ' +\n", rf)
    rf.write_text(t)
    print("patched", rf)

gf = root / "sandbox_tools/git.js"
g = gf.read_text()
if 'read_file(path="<folder>") shows its structure' in g:
    g = g.replace('read_file(path="<folder>") shows its structure', 'read_file(path="<project>") shows its file nodes', 1)
    gf.write_text(g)
    print("patched", gf)
else:
    print("git.js: anchor not found or already patched")
