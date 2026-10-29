#!/usr/bin/env python3
# 1) Whole-block replace as ONE engine edit (opReplaceBlock): insert the new block right after the old one,
#    delete the old one with all its parts, fold both inverse entries into one compound entry. The
#    one-edit-per-transaction guard, verify, commit and undo all see a single edit. Exposed to the engine
#    handler as replace_block (+ replace_block_next); not in the public schema (the sandbox edit flow uses it).
# 2) Temp files of checks inside a sandbox request go to the slot's own .read_file_state/tmp (lib/sandbox_tmp.js),
#    not the server-wide temp folder (29 Oct: a full per-user /tmp quota made every sandbox save fail, -122).
# 3) The sandbox save layer calls replace_block in one step (replaces the earlier two-call version, which the
#    one-edit guard correctly refused).
import sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
ma = root / "tools/master-architect"

def rep(text, old, new, path, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", path, text.count(old), repr(old[:120])); sys.exit(1)
    return text.replace(old, new)

# ---- engine
p = ma / "read_file.js"
s = p.read_text()
if "opReplaceBlock" in s:
    print("engine already patched"); sys.exit(0)
s = rep(s, "import { detectExternalRefs, gatherSpecs } from './lib/external_detect.js';\n",
        "import { detectExternalRefs, gatherSpecs } from './lib/external_detect.js';\n"
        "import { tmpBase } from './lib/sandbox_tmp.js';\n", p)
s = rep(s, "  const tmpPath = path.join(os.tmpdir(), `read_file_v3_${hash}${ext}`);\n",
        "  const tmpPath = path.join(tmpBase(), `read_file_v3_${hash}${ext}`);   // a sandbox's own slot, or the system temp\n", p)
s = rep(s, "function opDelete(buffer, addresses) {\n",
r"""// Whole-block replace as ONE edit (a function, loop, class ... with all its parts). The plain replace on a
// container changes only its first line, so: insert the new block right after the old one, delete the old one,
// and fold both inverse entries into one compound entry. The one-edit-per-transaction guard, verify, commit and
// undo all see a single edit. If the delete fails, the insert is rolled back and the buffer is as before.
function dropEditRows(entries) {
  for (const e of entries) {
    if (e && e.rowId) { try { getDb().prepare('DELETE FROM edits WHERE id = ?').run(e.rowId); } catch {} }
  }
}

function opReplaceBlock(buffer, address, nextAnchor, content) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const seg = buffer.findSegment(address);
  if (!seg) return { error: `No segment at address "${address}"` };
  if (seg.kind === 'whitespace' || seg.kind === 'gap') {
    return { error: `Address "${address}" is a <gap> (structural whitespace separator) and cannot be edited.` };
  }
  const before = buffer.editStack.length;
  const next = nextAnchor || 'end';
  let ins = opInsert(buffer, address, next, content);
  if (next !== 'end' && ins && typeof ins.error === 'string' && /No segment at address/.test(ins.error)) {
    ins = opInsert(buffer, address, 'end', content);
  }
  if (!ins || ins.error) {
    const undoneIns = buffer.editStack.splice(before);
    for (const e of undoneIns.reverse()) applyInverse(buffer, e);
    dropEditRows(undoneIns);
    return ins || { error: 'the new block could not be placed' };
  }
  const del = opDelete(buffer, [address]);
  if (!del || del.error) {
    const undone = buffer.editStack.splice(before);
    for (const e of [...undone].reverse()) applyInverse(buffer, e);
    dropEditRows(undone);
    buffer.invalidateVerify('replace_block rolled back');
    return del || { error: 'the old block could not be removed' };
  }
  const entries = buffer.editStack.splice(before);
  const last = entries[entries.length - 1];
  buffer.editStack.push({ ts: last.ts, kind: 'compound', segId: last.segId, entries });
  buffer.invalidateVerify('replace_block');
  return { replaced: address, block: true, dirty: buffer.isDirty() };
}

function opDelete(buffer, addresses) {
""", p)
s = rep(s, "function applyInverse(buffer, entry) {\n",
        "function applyInverse(buffer, entry) {\n"
        "  if (entry.kind === 'compound') {\n"
        "    // one edit made of several steps (replace_block): undo them newest first, drop their rows\n"
        "    for (const e of [...entry.entries].reverse()) applyInverse(buffer, e);\n"
        "    dropEditRows(entry.entries);\n"
        "    return;\n"
        "  }\n", p)
s = rep(s, "        args.delete || args.replace !== undefined;",
        "        args.delete || args.replace !== undefined || args.replace_block !== undefined;", p)
s = rep(s, "        if (args.replace !== undefined) {\n          if (args.content === undefined) return wrap({ error: 'replace requires content' });\n",
        "        if (args.replace_block !== undefined) {\n"
        "          if (args.content === undefined) return wrap({ error: 'replace_block requires content' });\n"
        "          const rbw = rbwGuard(buffer, [args.replace_block], 'replace');\n"
        "          if (rbw) return wrap(rbw);\n"
        "          clearReadMarks(args.path);\n"
        "          return await wrapMutate(opReplaceBlock(buffer, args.replace_block, args.replace_block_next, args.content), buffer);\n"
        "        }\n"
        "        if (args.replace !== undefined) {\n          if (args.content === undefined) return wrap({ error: 'replace requires content' });\n", p)
p.write_text(s); print("patched", p)

# ---- other checkers' temp folders
for rel, old, new, imp_anchor in [
    ("lib/config_validators.js", "fs.mkdtempSync(path.join(os.tmpdir(), 'cfgcheck-'))", "fs.mkdtempSync(path.join(tmpBase(), 'cfgcheck-'))", "import path from 'path';\n"),
    ("lib/metal_check.js", "fs.mkdtemp(path.join(os.tmpdir(), 'metal-check-'))", "fs.mkdtemp(path.join(tmpBase(), 'metal-check-'))", "import path from 'path';\n"),
]:
    q = ma / rel
    t = q.read_text()
    t = rep(t, old, new, q)
    t = rep(t, imp_anchor, imp_anchor + "import { tmpBase } from './sandbox_tmp.js';\n", q)
    q.write_text(t); print("patched", q)

# ---- sandbox save layer: one engine call
r = root / "sandbox_tools/read_file.js"
u = r.read_text()
start = u.index("async function replaceBlock(a, file, ctx) {")
end = u.index("\nasync function editAndSave(", start)
u = u[:start] + (
    "async function replaceBlock(a, file, ctx) {\n"
    "  // one engine edit (opReplaceBlock): insert new + delete old as a single compound edit\n"
    "  return tool.handler({ path: file, replace_block: a.replace_block, replace_block_next: a.replace_block_next || 'end', content: a.content }, ctx);\n"
    "}\n") + u[end:]
r.write_text(u); print("patched", r)
