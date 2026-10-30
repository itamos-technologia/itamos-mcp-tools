#!/usr/bin/env python3
# Make patch_node_skeleton.py re-runnable per file (project_view.js is already patched) and match both
# "file: rel," lines in editAndSave whatever their indentation.
import pathlib, sys
p = pathlib.Path(__file__).resolve().parent / "patch_node_skeleton.py"
s = p.read_text()
old_guard = 'if "CODE_LANGS" in s:\n    print("already patched"); sys.exit(0)\n'
if old_guard not in s:
    print("guard already changed")
else:
    # wrap the project_view section: skip it when already patched, continue with the other files
    a = s.index("s = rep(s, \"export function projectStructure(")
    b = s.index("pv.write_text(s)\nprint(\"patched\", pv)\n") + len("pv.write_text(s)\nprint(\"patched\", pv)\n")
    body = s[a:b]
    indented = "".join("    " + l if l.strip() else l for l in body.splitlines(True))
    s = s.replace(old_guard, "")
    s = s[:s.index(body)] + 'if "CODE_LANGS" in s:\n    print("project_view.js already patched")\nelse:\n' + indented + s[s.index(body) + len(body):]
old_file = 't = rep(t, "      file: rel,\\n", "      file: fileLabel(prefix, rel),\\n", rf, cnt=2)\n'
new_file = ('n_file = len(re.findall(r"\\n( +)file: rel,\\n", t))\n'
            'if n_file != 2:\n    print("ERROR file: rel count", n_file); sys.exit(1)\n'
            't = re.sub(r"\\n( +)file: rel,\\n", r"\\n\\1file: fileLabel(prefix, rel),\\n", t)\n')
if old_file in s:
    s = s.replace(old_file, new_file)
# the read_file.js section must also skip when already patched
s = s.replace('t = rf.read_text()\n', 't = rf.read_text()\nif "notFoundHelp" in t:\n    print("read_file.js already patched"); sys.exit(0)\n', 1)
p.write_text(s)
print("fixed")
