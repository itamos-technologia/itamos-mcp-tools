#!/usr/bin/env python3
# read_file(path=<project>, search="<word>") searches the whole project without opening anything: every file node
# containing the word, with the coordinates of definitions (segments whose name matches, with their lines) and of
# the lines containing it (with line numbers, since bug reports and stack traces quote lines). Capped per file and
# in total. With segment="<file coordinate>" the search stays inside that file (as before).
# Also: a path "<project>/<coordinate>" (e.g. "wce/e.h", plus segment="31") gets the exact call as its answer.
import sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent

def rep(text, old, new, where, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", where, text.count(old), repr(old[:100])); sys.exit(1)
    return text.replace(old, new)

rf = root / "sandbox_tools/read_file.js"
t = rf.read_text()
if "projectSearch" in t:
    print("read_file.js already patched")
else:
    t = rep(t, "const sandboxReadFile = {\n",
r"""// Project-wide search: every file node containing the word, with coordinates (definitions first, then lines with
// their line numbers). Files without the word are skipped by a quick text check; caps keep big projects readable.
async function projectSearch(project, term, ctx) {
  const db = getDb();
  const PER_FILE = 8, TOTAL = 60;
  const files = db.prepare(
    "SELECT address, rel_path, abs_path FROM files WHERE project_id = ? AND present_on_disk = 1 AND category != 'opaque_binary'"
  ).all(project.id).sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }));
  const q = term.toLowerCase();
  const nameHits = files.filter((f) => path.basename(f.rel_path).toLowerCase().includes(q))
    .map((f) => `${f.address} ${path.basename(f.rel_path)}`);
  const results = [];
  let shown = 0, filesWithHits = 0, truncated = false;
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f.abs_path, 'utf8'); } catch { continue; }
    if (!text.toLowerCase().includes(q)) continue;
    filesWithHits++;
    if (shown >= TOTAL) { truncated = true; continue; }
    let r = null;
    try { r = parseRes(await tool.handler({ path: f.abs_path, search: term }, ctx)); } catch { r = null; }
    const defs = [], uses = [];
    for (const m of (r && Array.isArray(r.matches) ? r.matches : [])) {
      const mm = String(m).match(/^(\S+)\s+(.*?)\s+\((\d+)-(\d+)\)$/);
      if (mm) defs.push(`${f.address}.${mm[1]}  ${mm[2]}  (definition, lines ${mm[3]}-${mm[4]})`);
    }
    if (r && Array.isArray(r.content_matches)) {
      for (const c of r.content_matches) uses.push(`${c.address ? `${f.address}.${c.address}` : f.address}  line ${c.line}: ${c.code}`);
    } else {
      text.split('\n').forEach((l, i) => {
        if (l.toLowerCase().includes(q)) uses.push(`${f.address}  line ${i + 1}: ${l.trim().slice(0, 160)}`);
      });
    }
    const all = [...defs, ...uses];
    const keep = all.slice(0, Math.min(PER_FILE, TOTAL - shown));
    shown += keep.length;
    results.push({ file: `${f.address} ${path.basename(f.rel_path)}`, hits: keep,
                   ...(all.length > keep.length ? { more_in_this_file: all.length - keep.length } : {}) });
  }
  return {
    project: project.name,
    search: term,
    ...(nameHits.length ? { file_names: nameHits } : {}),
    files_with_hits: filesWithHits,
    results,
    ...(truncated ? { note: `showing ${results.length} of ${filesWithHits} files: search inside one file with segment="<file coordinate>"` } : {}),
    next: results.length
      ? `Read a hit: read_file(path="${project.name}", segment="<coordinate>"); change it: read_file(path="${project.name}", edit="<coordinate>").`
      : 'Nothing found in any file. Try another word (a part of a name, an error message, a table name).',
  };
}

const sandboxReadFile = {
""", rf)
    t = rep(t, "    if (args && args.undo !== undefined && !isEditCall(args)) return undoChanges(args, ctx);\n",
            "    if (args && args.undo !== undefined && !isEditCall(args)) return undoChanges(args, ctx);\n"
            "    // search on a project (no segment): the whole project, without opening anything\n"
            "    if (args && !isEditCall(args) && typeof args.search === 'string' && args.search.trim() && args.segment === undefined && args.path) {\n"
            "      let target = null;\n"
            "      try { target = resolveProjectTarget(args.path); } catch { target = null; }\n"
            "      if (target && target.kind === 'project') return shimWrap(await projectSearch(target.project, args.search.trim(), ctx));\n"
            "    }\n", rf)
    # "<project>/<coordinate>" as path (+ optional numeric segment)
    t = rep(t, "  const coord = sent.replace(/^[./]+/, '');\n",
            "  let rest = sent;\n"
            "  for (const p of projects) if (sent.startsWith(p.name + '/')) { rest = sent.slice(p.name.length + 1); break; }\n"
            "  let coord = rest.replace(/^[./]+/, '');\n"
            "  if (/^[a-z]+(\\.[a-z]+)*$/.test(coord) && args?.segment !== undefined && /^\\d+(\\.\\d+)*$/.test(String(args.segment))) {\n"
            "    coord = `${coord}.${args.segment}`;   // \"wce/e.h\" + segment \"31\" -> e.h.31\n"
            "  }\n", rf)
    t = rep(t, ".describe('On a project: file nodes whose name matches. On a file node (segment=\"<file coordinate>\"): "
               "its parts whose name matches, plus content_matches: code lines containing the word, each with the address of the part "
               "that holds it. Use it to jump to an error message, a call or a field.');\n",
            ".describe('On a project (no segment): finds the word in every file without opening anything: each file node with the "
            "coordinates of definitions and of the lines containing it (with line numbers). With segment=\"<file coordinate>\": "
            "the same inside that file. Use it for a function, an error message, a field or a table name.');\n", rf)
    rf.write_text(t)
    print("patched", rf)

ef = root / "sandbox_tools/lib/edit_flow.js"
u = ef.read_text()
old = "  'Several at once with a list: segment=[\"e.h.31.3\", \"e.h.31.13\"]. search=\"<word>\" with segment=\"<file coordinate>\" returns the lines containing it with their addresses. ' +\n"
new = ("  'Several at once with a list: segment=[\"e.h.31.3\", \"e.h.31.13\"]. ' +\n"
       "  'search=\"<word>\" on the project finds it in every file without opening anything: file nodes with the coordinates of definitions and of the lines containing it (with line numbers); with segment=\"<file coordinate>\" only in that file. ' +\n")
if "on the project finds it in every file" in u:
    print("edit_flow.js already patched")
else:
    if u.count(old) != 1:
        print("ERROR anchor edit_flow", u.count(old)); sys.exit(1)
    ef.write_text(u.replace(old, new))
    print("patched", ef)
