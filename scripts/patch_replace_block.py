#!/usr/bin/env python3
# read_file (sandbox): replace on a container (function, loop, class, ...) swaps the WHOLE block.
# The engine's replace on a container changes only its first line, so the save layer does it as
# "insert the new block right after the old one, then delete the old one" in the edit buffer, followed
# by the usual single commit: one check, one saved version, one undo. If either step fails, discard
# drops both and the file stays unchanged. Before: rewriting a loop body took 1 replace + 3 deletes
# (8 calls with the fresh-read rule); now read + replace (2 calls).
import sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent

def rep(text, old, new, path, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", path, text.count(old), repr(old[:110])); sys.exit(1)
    return text.replace(old, new)

# ---------------------------------------------------------------- save layer: sandbox_tools/read_file.js
p = root / "sandbox_tools/read_file.js"
s = p.read_text()
if "replace_block" in s:
    print("already patched"); sys.exit(0)
s = rep(s, "const EDIT_VERBS = ['replace', 'insert', 'delete', 'move', 'comment_out', 'uncomment', 'paste'];",
        "const EDIT_VERBS = ['replace', 'replace_block', 'insert', 'delete', 'move', 'comment_out', 'uncomment', 'paste'];", p)
s = rep(s, "  for (const k of ['replace', 'comment_out', 'uncomment']) if (typeof a[k] === 'string') t.push(a[k]);",
        "  for (const k of ['replace', 'replace_block', 'comment_out', 'uncomment']) if (typeof a[k] === 'string') t.push(a[k]);", p)
s = rep(s, "  for (const k of ['replace', 'comment_out', 'uncomment']) {\n    if (typeof args[k] === 'string') fields.push([args[k], (v) => { args[k] = v; }]);\n  }\n",
        "  for (const k of ['replace', 'replace_block', 'comment_out', 'uncomment']) {\n    if (typeof args[k] === 'string') fields.push([args[k], (v) => { args[k] = v; }]);\n  }\n"
        "  if (typeof args.replace_block_next === 'string' && !isAnchor(args.replace_block_next)) {\n"
        "    fields.push([args.replace_block_next, (v) => { args.replace_block_next = v; }]);\n  }\n", p)
s = rep(s, "  if (typeof a.replace === 'string') return `replace ${P(a.replace)}`;\n",
        "  if (typeof a.replace_block === 'string') return `replace ${P(a.replace_block)} (whole block)`;\n"
        "  if (typeof a.replace === 'string') return `replace ${P(a.replace)}`;\n", p)
s = rep(s, "async function editAndSave(a, origPath, prefix, ctx) {\n",
r"""// Whole-block replace (a function, loop, class ...): the engine's replace on a container changes only its
// first line, so the new block goes in right after the old one and the old one (with all its parts) is
// deleted, both in the edit buffer, before the single commit in editAndSave: one check, one saved version,
// one undo. If either step fails, discard drops both and the file stays as it was.
async function replaceBlock(a, file, ctx) {
  const coord = a.replace_block;
  const insertAfter = async (next) => parseRes(await tool.handler({ path: file, insert: { between: [coord, next], content: a.content } }, ctx));
  const next = a.replace_block_next || 'end';
  let ins = await insertAfter(next);
  if (next !== 'end' && ins && typeof ins.error === 'string' && /No segment at address/.test(ins.error)) ins = await insertAfter('end');
  if (!ins || ins.error || !ins.inserted) {
    await tool.handler({ path: file, discard: true }, ctx);
    return shimWrap({ error: `The new block could not be placed: ${ins?.error || 'unknown error'}. Nothing was changed.` });
  }
  try { await tool.handler({ path: file, segment: coord }, ctx); } catch { /* unlock the old block for the delete */ }
  const del = parseRes(await tool.handler({ path: file, delete: [coord] }, ctx));
  if (!del || del.error || !del.deleted) {
    await tool.handler({ path: file, discard: true }, ctx);
    return shimWrap({ error: `The old block could not be removed: ${del?.error || 'unknown error'}. Nothing was changed.` });
  }
  return shimWrap({ ...del, replaced: coord });
}

async function editAndSave(a, origPath, prefix, ctx) {
""", p)
s = rep(s, "  const editRes = await tool.handler(a, ctx);\n",
        "  const editRes = a.replace_block !== undefined ? await replaceBlock(a, file, ctx) : await tool.handler(a, ctx);\n", p)
p.write_text(s)
print("patched", p)

# ---------------------------------------------------------------- two-call layer: sandbox_tools/lib/edit_flow.js
q = root / "sandbox_tools/lib/edit_flow.js"
t = q.read_text()
t = rep(t, "  // replace on a container would only change its first line: edit a child.\n  if (!isContainer(seg)) opts.push('replace');\n",
        "  // replace on a container swaps the WHOLE block (save layer: insert new + delete old, one save).\n  opts.push('replace');\n", q)
t = rep(t, "  const out = { ...o };\n",
        "  const out = { ...o };\n"
        "  // the engine's note describes its own replace (first line only); here replace on a block swaps all of it\n"
        "  if (typeof out.note === 'string') out.note = out.note.replace(/ Replace on \"[^\"]*\" itself changes only its first line\\(s\\)\\./, ' replace on the block itself swaps the whole block.');\n", q)
t = rep(t, "    ...(isContainer(o) ? { note: 'This is a container. To change code inside it, read the child segment you need and edit that one.' } : {}),\n",
        "    ...(isContainer(o) ? { note: 'This block has parts. replace swaps the WHOLE block: send it complete, from its first line to its end. To change one part only, read that part and edit it.' } : {}),\n", q)
t = rep(t, "if (action === 'replace') { call.replace = t.coord; call.content = content; }",
        "if (action === 'replace' && isContainer(seg)) {\n"
        "    // whole block: the save layer inserts the new block after the old one and deletes the old one, one save\n"
        "    call.replace_block = t.coord; call.replace_block_next = neighbour(t.coord, 1) || 'end'; call.content = content;\n"
        "  } else if (action === 'replace') { call.replace = t.coord; call.content = content; }", q)
t = rep(t, "One segment per edit. Every edit is checked and saved at once ",
        "One segment per edit; replace on a block (a function, loop, class ...) swaps the whole block. Every edit is checked and saved at once ", q)
q.write_text(t)
print("patched", q)
