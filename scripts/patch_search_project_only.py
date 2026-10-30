#!/usr/bin/env python3
# search is always project-wide (also when a segment is passed along); no single-file mode.
# "definition" only for real definitions (function, class, method, declared names), not call statements the engine
# names after the call ("expression data.add_chat"); a definition's own first line is not repeated as a line hit.
import sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
def rep(text, old, new, where, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", where, text.count(old), repr(old[:100])); sys.exit(1)
    return text.replace(old, new)

rf = root / "sandbox_tools/read_file.js"
t = rf.read_text()
if "DEF_KINDS" in t:
    print("read_file.js already patched")
else:
    t = rep(t, "async function projectSearch(project, term, ctx) {\n",
            "const DEF_KINDS = /^(function|async function|method|class|struct|interface|enum|type|trait|impl|module|namespace|"
            "lexical_declaration|variable_declaration|const|let|var|decorated_definition|def)\\b/i;\n\n"
            "async function projectSearch(project, term, ctx) {\n", rf)
    t = rep(t, "      if (mm) defs.push(`${f.address}.${mm[1]}  ${mm[2]}  (definition, lines ${mm[3]}-${mm[4]})`);\n",
            "      if (mm && DEF_KINDS.test(mm[2])) {\n"
            "        defs.push(`${f.address}.${mm[1]}  ${mm[2]}  (definition, lines ${mm[3]}-${mm[4]})`);\n"
            "        defStarts.add(`${mm[1]}|${mm[3]}`);\n"
            "      }\n", rf)
    t = rep(t, "    const defs = [], uses = [];\n", "    const defs = [], uses = [];\n    const defStarts = new Set();\n", rf)
    t = rep(t, "      for (const c of r.content_matches) uses.push(`${c.address ? `${f.address}.${c.address}` : f.address}  line ${c.line}: ${c.code}`);\n",
            "      for (const c of r.content_matches) {\n"
            "        if (defStarts.has(`${c.address}|${c.line}`)) continue;   // the definition line itself is already listed\n"
            "        uses.push(`${c.address ? `${f.address}.${c.address}` : f.address}  line ${c.line}: ${c.code}`);\n"
            "      }\n", rf)
    t = rep(t, "    if (args && !isEditCall(args) && typeof args.search === 'string' && args.search.trim() && args.segment === undefined && args.path) {\n",
            "    if (args && !isEditCall(args) && typeof args.search === 'string' && args.search.trim() && args.path) {\n", rf)
    t = rep(t, "    // search on a project (no segment): the whole project, without opening anything\n",
            "    // search is always the whole project, without opening anything (a segment passed along is ignored)\n", rf)
    t = rep(t, "    ...(truncated ? { note: `showing ${results.length} of ${filesWithHits} files: search inside one file with segment=\"<file coordinate>\"` } : {}),\n",
            "    ...(truncated ? { note: `showing ${results.length} of ${filesWithHits} files: use a more specific word` } : {}),\n", rf)
    t = rep(t, ".describe('On a project (no segment): finds the word in every file without opening anything: each file node with the "
               "coordinates of definitions and of the lines containing it (with line numbers). With segment=\"<file coordinate>\": "
               "the same inside that file. Use it for a function, an error message, a field or a table name.');\n",
            ".describe('Finds the word in the whole project without opening anything: each file node with the coordinates of "
            "definitions and of the lines containing it (with line numbers). Use it for a function, an error message, a field or a table name.');\n", rf)
    rf.write_text(t)
    print("patched", rf)

ef = root / "sandbox_tools/lib/edit_flow.js"
u = ef.read_text()
old = "  'search=\"<word>\" on the project finds it in every file without opening anything: file nodes with the coordinates of definitions and of the lines containing it (with line numbers); with segment=\"<file coordinate>\" only in that file. ' +\n"
new = "  'search=\"<word>\" finds it in the whole project without opening anything: file nodes with the coordinates of definitions and of the lines containing it (with line numbers). ' +\n"
if new in u:
    print("edit_flow.js already patched")
else:
    if u.count(old) != 1:
        print("ERROR anchor edit_flow", u.count(old)); sys.exit(1)
    ef.write_text(u.replace(old, new))
    print("patched", ef)
