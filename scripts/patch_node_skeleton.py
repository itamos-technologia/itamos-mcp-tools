#!/usr/bin/env python3
# Sandbox read_file: the project skeleton becomes a graph of file nodes, and no file-system path reaches the model.
#  - read_file(path=<project>): one line per code file: coordinate, file name (language, lines), -> files it uses,
#    <- files that use it (coordinates), ext: databases / servers / programs; non-code files in "other". No folders,
#    no paths. Addressing a node (segment="<file coordinate>") shows the file skeleton as before.
#  - every read result: an absolute "path" becomes file: "<coordinate> <name>"; edit / undo results name files by
#    coordinate; the project list has no folders.
#  - "No file, folder or project named ..." answers tell the right call (a coordinate or a file name sent as path).
#  - descriptions: path = a project name; files and code are reached by segment coordinates only.
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent

def rep(text, old, new, where, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", where, text.count(old), repr(old[:100])); sys.exit(1)
    return text.replace(old, new)

# ------------------------------------------------------------------ project_view.js
pv = root / "tools/master-architect/lib/project_view.js"
s = pv.read_text()
if "CODE_LANGS" in s:
    print("project_view.js already patched")
else:
    s = rep(s, "export function projectStructure(project, { search = null, full = false, subRel = '' } = {}) {\n",
    r"""// ── Project skeleton: file nodes and their data flow (no folders, no paths) ──
    // One line per code file: coordinate, file name (language, lines), -> the files it uses, <- the files that use it
    // (coordinates), ext: the databases, servers and programs it talks to. Other files (docs, configs, images) are
    // listed compactly by coordinate and name. A model never needs a path: everything is opened by coordinate.
    const CODE_LANGS = new Set(['python', 'javascript', 'typescript', 'tsx', 'jsx', 'go', 'rust', 'c', 'cpp', 'java',
      'kotlin', 'swift', 'ruby', 'php', 'csharp', 'bash', 'shell', 'lua', 'scala', 'dart', 'zig', 'haskell', 'r', 'julia',
      'perl', 'elixir', 'erlang', 'ocaml', 'fsharp', 'sql', 'cuda', 'hip', 'metal', 'vue', 'svelte']);

    export function projectStructure(project, { search = null, full = false, subRel = '' } = {}) {
      const db = getDb();
      const files = db.prepare(
        'SELECT address, rel_path, language, line_count, category FROM files WHERE project_id = ? AND present_on_disk = 1'
      ).all(project.id);
      const base = (rel) => rel.split('/').pop();
      const byAddr = new Map(files.map((f) => [f.address, f]));
      const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
      const uses = new Map(), usedBy = new Map(), ext = new Map();
      let edges = [];
      try { edges = getTopology(project.id).edges || []; } catch { /* no data flow known yet */ }
      for (const e of edges) {
        if (!byAddr.has(e.from)) continue;
        if (e.kind === 'imports') {
          if (byAddr.has(e.to) && e.to !== e.from) { add(uses, e.from, e.to); add(usedBy, e.to, e.from); }
        } else if (e.kind === 'db_connection') {
          add(ext, e.from, `db ${e.to_name || e.to}`);
        } else {
          add(ext, e.from, String(e.to_name || e.to));
        }
      }
      const under = (rel) => !subRel || rel === subRel || rel.startsWith(subRel + '/');
      let sel = files.filter((f) => under(f.rel_path));
      if (search) {
        const q = search.toLowerCase();
        sel = sel.filter((f) => f.rel_path.toLowerCase().includes(q));
      }
      sel.sort((a, b) => natural(a.address, b.address));
      const label = (addr) => `${addr} ${base(byAddr.get(addr).rel_path)}`;
      const isCode = (f) => f.category !== 'opaque_binary'
        && (CODE_LANGS.has(f.language) || uses.has(f.address) || usedBy.has(f.address) || ext.has(f.address));
      const nodes = [], other = [];
      for (const f of sel) {
        if (!isCode(f)) { other.push(label(f.address)); continue; }
        let line = `${label(f.address)} (${f.language || '?'}${f.line_count != null ? `, ${f.line_count}` : ''})`;
        const u = [...(uses.get(f.address) || [])].sort(natural);
        const ub = [...(usedBy.get(f.address) || [])].sort(natural);
        const x = [...(ext.get(f.address) || [])].sort();
        if (u.length) line += ` → ${u.map(label).join(', ')}`;
        if (ub.length) line += ` ← ${ub.join(', ')}`;
        if (x.length) line += ` | ext: ${x.join(', ')}`;
        nodes.push(line);
      }
      const entry = sel.filter((f) => isCode(f) && !usedBy.has(f.address) && uses.has(f.address)).map((f) => label(f.address));

      const broken = db.prepare(`
        SELECT COUNT(*) c FROM imports i JOIN files f ON f.id = i.file_id
        WHERE f.project_id = ? AND i.is_external = 0 AND i.resolved_file_id IS NULL
          AND (? = '' OR substr(f.rel_path, 1, length(?) + 1) = ? || '/')`).get(project.id, subRel, subRel, subRel).c;
      let environment = describeEnvironment(project.root_path);
      if (environment && environment.includes('/') && /: \//.test(environment)) environment = 'Python venv (outside the project)';
      const head = {
        project: project.name,
        files: sel.length,
        ...(environment ? { environment } : {}),
        ...(search ? { search } : {}),
        ...(broken ? { broken_imports: broken } : {}),
      };
      const legend = 'Each node: coordinate, file name (language, lines), → files it uses, ← files that use it, '
        + 'ext: databases / servers / programs it talks to.';
      const next = `Open a file node: read_file(path="${project.name}", segment="<file coordinate>") shows its functions and `
        + `classes with coordinates; a part directly: segment="<file coordinate>.<part>". Find a file by name: search="<word>".`;
      const view = { ...head, legend, ...(entry.length ? { entry_points: entry } : {}), nodes, ...(other.length ? { other } : {}), next };
      if (full || tokens(view) <= TOKEN_LIMIT) return view;

      // Too big: groups by the first coordinate letter, with a few file names, then a search.
      const groups = new Map();
      for (const f of sel) {
        const g = f.address.split('.')[0];
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(base(f.rel_path));
      }
      return {
        ...head,
        too_large: true,
        skeleton_tokens: tokens(view),
        overview: [...groups.entries()].sort((a, b) => natural(a[0], b[0]))
          .map(([g, names]) => `${g}.*  ${names.length} files (e.g. ${names.slice(0, 4).join(', ')})`),
        next: `Narrow it: read_file(path="${project.name}", search="<part of a file name>"), or open a file node by `
          + `coordinate. full_skeleton=true forces the whole list.`,
      };
    }

    // The earlier folder-tree view (kept for reference; not used by read_file).
    function projectTree(project, { search = null, full = false, subRel = '' } = {}) {
    """, pv)
    s = rep(s, "    .map(n => label(n.id, n.rel_path));\n", "    .map(n => label(n.id, n.name));\n", pv)
    s = rep(s, "    name: p.name,\n    folder: p.root_path,\n", "    name: p.name,\n", pv)
    s = rep(s, "    ? { projects: rows, next: 'read_file(path=\"<name>\") shows a project\\'s structure' }\n",
            "    ? { projects: rows, next: 'read_file(path=\"<name>\") shows its file nodes and their data flow' }\n", pv)
    pv.write_text(s)
    print("patched", pv)

# ------------------------------------------------------------------ sandbox read_file.js
rf = root / "sandbox_tools/read_file.js"
t = rf.read_text()
if "notFoundHelp" in t:
    print("read_file.js already patched"); sys.exit(0)
if "notFoundHelp" in t:
    print("read_file.js already patched"); sys.exit(0)
# path / segment / search descriptions
t = rep(t, "publicSchema.segment = z.union(",
    "publicSchema.path = z.string().optional()\n"
    "  .describe('A project name (read_file() lists them). Omit to list your projects. Files and code are opened by coordinate with segment, never by path.');\n"
    "publicSchema.segment = z.union(", rf)
t = rep(t, ".describe('In a file: a segment number (\"31\" or \"31.17\"). In a project: a coordinate, a file (\"d.a.f\") or a file plus segment (\"d.a.f.31.17\"). ",
        ".describe('A coordinate in the project: a file node (\"e.h\") or a part of it (\"e.h.31.17\"). ", rf)
m = re.search(r"\.describe\('On a project: files and folders whose path matches\.[^\n]*'\);\n", t)
if not m:
    print("ERROR search describe"); sys.exit(1)
t = t[:m.start()] + (".describe('On a project: file nodes whose name matches. On a file node (segment=\"<file coordinate>\"): "
    "its parts whose name matches, plus content_matches: code lines containing the word, each with the address of the part "
    "that holds it. Use it to jump to an error message, a call or a field.');\n") + t[m.end():]
# edit results: file by coordinate
t = rep(t, "async function editAndSave(a, origPath, prefix, ctx) {\n",
        "// Files are named by coordinate and file name, never by path.\n"
        "const fileLabel = (prefix, rel) => (prefix ? `${prefix} ` : '') + path.basename(rel);\n\n"
        "async function editAndSave(a, origPath, prefix, ctx) {\n", rf)
n_file = len(re.findall(r"\n( +)file: rel,\n", t))
if n_file != 2:
    print("ERROR file: rel count", n_file); sys.exit(1)
t = re.sub(r"\n( +)file: rel,\n", r"\n\1file: fileLabel(prefix, rel),\n", t)
# undo results
t = rep(t, "    undone.push({ reverted: row.action, file: rel });\n",
        "    const addr = db.prepare('SELECT address FROM files WHERE abs_path = ?').get(row.abs_path)?.address;\n"
        "    undone.push({ reverted: row.action, file: (addr ? `${addr} ` : '') + path.basename(rel) });\n", rf)
# helpers + handler
t = rep(t, "const sandboxReadFile = {\n",
r"""// No file-system path reaches the model: an absolute "path" in a result becomes file: "<coordinate> <name>".
function hidePaths(out, prefix) {
  if (!out || typeof out !== 'object') return out;
  if (typeof out.path === 'string' && out.path.startsWith('/')) {
    const name = path.basename(out.path);
    delete out.path;
    out.file = prefix ? `${prefix} ${name}` : name;
  }
  if (typeof out.folder === 'string' && out.folder.startsWith('/')) delete out.folder;
  return out;
}

// A path that is not a project: say what path takes, and point to the right call when the sent text is a
// coordinate (e.g. "e.h") or ends in a file name of a project (e.g. "e/ios_handler.py").
function notFoundHelp(args) {
  const sent = String(args?.path ?? '');
  const slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir || '';
  const db = getDb();
  const projects = db.prepare('SELECT id, name, root_path FROM projects').all()
    .filter((p) => slot && (p.root_path === slot || p.root_path.startsWith(slot + '/')));
  const names = projects.map((p) => p.name);
  const base = {
    error: `"${sent}" is not a project. path takes a project name: ${names.length ? names.join(', ') : '(none yet)'}. `
      + 'Files and code are opened by coordinate with segment.',
  };
  if (!projects.length) return { ...base, next: 'Clone a repository with git, or start a project with write_file(project="<name>").' };
  const coord = sent.replace(/^[./]+/, '');
  if (/^[a-z]+(\.[a-z]+)*(\.\d+)*$/.test(coord)) {
    const fileCoord = coord.split(/\.(?=\d)/)[0];
    for (const p of projects) {
      const f = db.prepare('SELECT rel_path FROM files WHERE project_id = ? AND address = ?').get(p.id, fileCoord);
      if (f) return { ...base, next: `read_file(path="${p.name}", segment="${coord}")  (${path.basename(f.rel_path)})` };
    }
  }
  const name = path.basename(sent);
  if (name && name.includes('.')) {
    const hits = [];
    for (const p of projects) {
      for (const f of db.prepare('SELECT address FROM files WHERE project_id = ? AND (rel_path = ? OR rel_path LIKE ?)')
        .all(p.id, name, '%/' + name)) hits.push(`read_file(path="${p.name}", segment="${f.address}")  (${name})`);
    }
    if (hits.length) return { ...base, next: hits.length === 1 ? hits[0] : hits.slice(0, 5) };
  }
  return { ...base, next: `read_file(path="${projects[0].name}") shows its file nodes with their coordinates.` };
}

const sandboxReadFile = {
""", rf)
t = rep(t,
    "    const res = await tool.handler(t.args, ctx);\n"
    "    if (!t.filePrefix) return res;\n"
    "    try {\n"
    "      const text = res?.content?.[0]?.text;\n"
    "      return shimWrap(toProjectCoords(JSON.parse(text), t.filePrefix));\n"
    "    } catch {\n"
    "      return res;   // not JSON: pass it through unchanged\n"
    "    }\n",
    "    const res = await tool.handler(t.args, ctx);\n"
    "    let out;\n"
    "    try { out = JSON.parse(res?.content?.[0]?.text); } catch { return res; }   // not JSON: pass it through unchanged\n"
    "    if (out && typeof out.error === 'string' && /^No file, folder or project named /.test(out.error)) {\n"
    "      return shimWrap(notFoundHelp(args));\n"
    "    }\n"
    "    if (t.filePrefix) out = toProjectCoords(out, t.filePrefix);\n"
    "    return shimWrap(hidePaths(out, t.filePrefix));\n", rf)
# inner description (consistency)
t = rep(t, "  'path=<project name or folder>: its structure only, no code: folders and files with coordinates ' +\n"
        "  '(letters = location, e.g. \"d.a.f\"); over ~3000 tokens it asks for search. A folder not scanned yet is scanned first. ' +\n",
        "  'path=<project>: its file nodes (coordinate, file name, data flow: → uses, ← used by, ext: databases/servers); ' +\n"
        "  'over ~3000 tokens it asks for search. ' +\n", rf)
t = rep(t, "  'path=<file> works the same with plain segment numbers. ' +\n", "", rf)
rf.write_text(t)
print("patched", rf)

# ------------------------------------------------------------------ edit_flow.js (the description models see)
ef = root / "sandbox_tools/lib/edit_flow.js"
u = ef.read_text()
u = rep(u, "  'Finding code: path=<project or folder> gives its structure with coordinates (e.g. \"d.a.f\"); segment=\"<file coordinate>\" gives that file\\'s map; ' +\n",
        "  'Finding code: read_file(path=\"<project>\") shows its file nodes: coordinate, file name and data flow (→ uses, ← used by, ext: databases/servers); ' +\n"
        "  'segment=\"<file coordinate>\" (e.g. \"e.h\") opens a file node: its functions and classes with coordinates; ' +\n", ef)
u = rep(u, "'\"[off] ...\" is deactivated code. path=<file> works the same with plain segment numbers. ' +\n",
        "'\"[off] ...\" is deactivated code. path is always a project name: files and code are reached by coordinate only. ' +\n", ef)
ef.write_text(u)
print("patched", ef)
