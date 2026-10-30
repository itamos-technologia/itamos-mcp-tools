#!/usr/bin/env python3
# Editing gets its own verb; reading is only reading.
#   read_file(path="wce", segment=...)            read only (lists allowed), plus a hint how to change the code
#   read_file(path="wce", edit="X")               opens X: its current code and the actions; X is now open
#   read_file(path="wce", edit="X", action=...)   runs only if X is open and the file unchanged; a save closes every
#                                                 open segment of that file; a rejected change keeps X open
#   an action on a segment that is not open -> "open it first" (nothing runs: a repeated delete/move after the
#   coordinates shifted can never hit the wrong segment)
# No "read before edit" rule anywhere. Also: a segment list sent as one string ('["a","b"]') is parsed as a list.
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent

def rep(text, old, new, where, cnt=1):
    if text.count(old) != cnt:
        print("ERROR anchor", where, text.count(old), repr(old[:100])); sys.exit(1)
    return text.replace(old, new)

# ------------------------------------------------------------------ edit_flow.js
ef = root / "sandbox_tools/lib/edit_flow.js"
s = ef.read_text()
if "readOnlyView" in s:
    print("edit_flow.js already patched")
else:
    s = rep(s, "const exRead = (p, seg) => `read_file(path=${q(p)}, segment=${q(seg)})`;\n",
            "const exRead = (p, seg) => `read_file(path=${q(p)}, segment=${q(seg)})`;\n"
            "const exOpen = (p, c) => `read_file(path=${q(p)}, edit=${q(c)})`;\n\n"
            "// A segment list may arrive as one string: '[\"e.f.17.15\",\"e.f.17.17\"]' or 'e.f.17.15, e.f.17.17'.\n"
            "export function segmentList(seg) {\n"
            "  if (Array.isArray(seg)) return seg.map((x) => String(x).trim()).filter(Boolean);\n"
            "  if (typeof seg !== 'string') return null;\n"
            "  const t = seg.trim();\n"
            "  if (t.startsWith('[')) {\n"
            "    try { const a = JSON.parse(t); if (Array.isArray(a)) return a.map((x) => String(x).trim()).filter(Boolean); } catch { /* fall through */ }\n"
            "  }\n"
            "  if (!t.includes(',')) return null;\n"
            "  return t.replace(/^\\[|\\]$/g, '').split(',').map((x) => x.trim().replace(/^[\"'`]+|[\"'`]+$/g, '')).filter(Boolean);\n"
            "}\n", ef)
    # plain reads: read only
    rep_old = ("function augmentRead(res, args, ctx) {\n"
               "  const obj = parse(res);\n"
               "  if (!obj) return res;\n"
               "  const multi = Array.isArray(args.segment)\n"
               "    || (typeof args.segment === 'string' && args.segment.includes(','));\n"
               "  if (multi && Array.isArray(obj.segments)) {\n"
               "    const list = Array.isArray(args.segment) ? args.segment : args.segment.split(',');\n"
               "    const addrs = list.map((s) => String(s).trim()).filter(Boolean).slice(0, 20);\n"
               "    if (addrs.length !== obj.segments.length) return res;\n"
               "    obj.segments = obj.segments.map((s, i) => (isSegmentRead(s) ? addEditBlock(s, ctx, args.path, addrs[i]) : s));\n"
               "    return wrap(obj);\n"
               "  }\n"
               "  return isSegmentRead(obj) ? wrap(addEditBlock(obj, ctx, args.path, args.segment)) : res;\n"
               "}\n")
    rep_new = ("// A plain read (segment=) is only reading: the code, and how to change it. Nothing is opened.\n"
               "function readOnlyView(o, ctx, jailedPath, coord) {\n"
               "  const loc = locate(jailedPath, coord);\n"
               "  if (!loc) return o;\n"
               "  let indent = '';\n"
               "  try { indent = lineIndent(loc.abs, o.lines); } catch { indent = ''; }\n"
               "  const out = { ...o };\n"
               "  if (typeof out.note === 'string') {\n"
               "    out.note = out.note.replace(/ Every part is now readable and editable by its address\\./, ' Each part can be read, or opened for a change, by its address.')\n"
               "      .replace(/ Replace on \"[^\"]*\" itself changes only its first line\\(s\\)\\./, '');\n"
               "  }\n"
               "  if (!isContainer(o) && typeof out.text === 'string') out.text = toShown(out.text, indent);\n"
               "  out.next = `To change this code: ${exOpen(shownPath(ctx, jailedPath), coord)}`;\n"
               "  return out;\n"
               "}\n\n"
               "function augmentRead(res, args, ctx) {\n"
               "  const obj = parse(res);\n"
               "  if (!obj) return res;\n"
               "  const list = segmentList(args.segment);\n"
               "  if (list && Array.isArray(obj.segments)) {\n"
               "    const addrs = list.slice(0, 20);\n"
               "    if (addrs.length !== obj.segments.length) return res;\n"
               "    obj.segments = obj.segments.map((s, i) => (isSegmentRead(s) ? readOnlyView(s, ctx, args.path, addrs[i]) : s));\n"
               "    return wrap(obj);\n"
               "  }\n"
               "  return isSegmentRead(obj) ? wrap(readOnlyView(obj, ctx, args.path, args.segment)) : res;\n"
               "}\n")
    s = rep(s, rep_old, rep_new, ef)
    # opened segment: its block keeps the actions; the next call is the action
    s = rep(s, "    content_rule: 'Write content from column 0, like text above; it is indented for you. Start with an empty line for a blank line above it.',\n",
            "    open: 'This segment is open for one change. Send one of the options with edit, action (and content).',\n"
            "    content_rule: 'Write content from column 0, like text above; it is indented for you. Start with an empty line for a blank line above it.',\n", ef)
    # stray action/content without edit
    s = rep(s, "    error: `${[...stray, ...(action ? ['action'] : [])].join(', ')} given without edit, so nothing was changed. An edit needs the token from a read of that segment.`,\n"
               "    example: [\n"
               "      `1) ${exRead(shownPath(ctx, args.path), args.segment !== undefined && !Array.isArray(args.segment) ? args.segment : '<coordinate>')}`,\n"
               "      `2) ${exEdit('<coordinate from step 1>', act, '<project>')}`,\n"
               "    ],\n",
            "    error: `${[...stray, ...(action ? ['action'] : [])].join(', ')} given without edit, so nothing was changed. Changing code goes through edit: open the segment, then send the action.`,\n"
            "    example: [\n"
            "      `1) ${exOpen(shownPath(ctx, args.path), args.segment !== undefined && !Array.isArray(args.segment) ? args.segment : '<coordinate>')}`,\n"
            "      `2) ${exEdit('<that coordinate>', act, shownPath(ctx, args.path))}`,\n"
            "    ],\n", ef)
    # runEdit: open mode, not-open message, closing after a save
    s = rep(s, "  if (args.segment !== undefined || args.search !== undefined) {\n"
               "    return { error: 'An edit call takes only edit, action and content (to/from for move/paste). Reading and editing are two separate calls, so nothing was changed.', example: tokenEx(action) };\n"
               "  }\n",
            "  if (args.segment !== undefined || args.search !== undefined) {\n"
            "    return { error: 'An edit call takes only path, edit, action and content (to/from for move/paste). Reading (segment) and changing (edit) are separate calls, so nothing was changed.', example: exOpen(proj, String(args.edit)) };\n"
            "  }\n"
            "  // edit alone opens the segment: its current code and the actions\n"
            "  if (!action && args.content === undefined && args.to === undefined && args.from === undefined) {\n"
            "    const coord = String(args.edit).trim();\n"
            "    if (typeof args.path !== 'string' || !args.path) {\n"
            "      return { error: 'Opening a segment needs path (the project) and edit (the coordinate).', example: exOpen('<project>', coord) };\n"
            "    }\n"
            "    const seg = parse(await inner.handler({ path: args.path, segment: coord }, ctx));\n"
            "    if (!isSegmentRead(seg)) {\n"
            "      return { error: seg && seg.error ? seg.error : `Nothing to open at ${coord}.`, example: exOpen(proj, '<coordinate>') };\n"
            "    }\n"
            "    return addEditBlock(seg, ctx, args.path, coord);   // registers it as open\n"
            "  }\n", ef)
    s = rep(s, "      error: `You have not read ${t.coord}${proj !== '<project>' ? ` in ${proj}` : ''} yet (or the server restarted), so nothing was changed. `\n"
               "        + 'A segment can be edited only after you read it.',\n"
               "      example: [`1) ${exRead(proj, t.coord)}`, `2) ${exEdit(t.coord, EDIT_ACTIONS.includes(action) ? action : 'replace', proj)}`],\n",
            "      error: `${t.coord} is not open, so nothing was changed. Open it first: you get its current code and the actions.`,\n"
            "      example: exOpen(proj, t.coord),\n", ef)
    s = rep(s, "      error: 'edit takes the coordinate of a segment you read (e.g. \"e.h.31.21.1\"), so nothing was changed.',\n"
               "      example: [`1) ${exRead(proj, '<coordinate>')}`, `2) ${exEdit('<that coordinate>', EDIT_ACTIONS.includes(action) ? action : 'replace', proj)}`],\n",
            "      error: 'edit takes a coordinate (e.g. \"e.h.31.21.1\"), so nothing was changed.',\n"
            "      example: exOpen(proj, '<coordinate>'),\n", ef)
    s = rep(s, "      reason: 'The file changed after you read this segment (every save changes the file). Below is the same address read again: check it is still the code you meant, then edit it by its coordinate.',\n",
            "      reason: 'The file changed since you opened this segment (every save changes the file). It is opened again below with its current code: check it is still the code you meant, then send the action.',\n", ef)
    s = rep(s, "    out.next = `Nothing was saved and the file is unchanged. Fix the content and send it again: ${tokenEx(action)}`;\n"
               "  } else if (out.saved) {\n"
               "    out.next = `Saved. Read again before the next edit of this file (addresses may have moved), e.g. ${exRead(p, '<address from now>')}`;\n"
               "  } else if (out.error) {\n"
               "    out.example = exRead(p, t.coord);\n"
               "  }\n",
            "    out.next = `Nothing was saved and the file is unchanged; the segment is still open. Fix the content and send it again: ${tokenEx(action)}`;\n"
            "  } else if (out.saved) {\n"
            "    closeFile(ctx, t.abs);\n"
            "    out.next = `Saved. The open segments of this file are closed (coordinates may have moved). To change more: ${exOpen(p, '<coordinate from now>')}`;\n"
            "  } else if (out.error) {\n"
            "    out.example = exOpen(p, t.coord);\n"
            "  }\n", ef)
    s = rep(s, "async function runEdit(inner, args, ctx) {\n",
            "// After a save every open segment of that file is closed: coordinates may have moved.\n"
            "function closeFile(ctx, abs) {\n"
            "  const rel = path.relative(ctx.sandboxDir, abs);\n"
            "  for (const [k, b] of READS) if (k.startsWith(`${ctx.sandboxDir}|`) && b.f === rel) READS.delete(k);\n"
            "}\n\n"
            "async function runEdit(inner, args, ctx) {\n", ef)
    # description + schema
    a = s.index("export const DESCRIPTION = ")
    b = s.index("export function withEditFlow(")
    s = s[:a] + (
        "export const DESCRIPTION = 'Read code and change it safely. read_file() lists your projects. ' +\n"
        "  'READING: read_file(path=\"<project>\") shows its file nodes: coordinate, file name and data flow (→ uses, ← used by, ext: databases/servers). ' +\n"
        "  'segment=\"<file coordinate>\" (e.g. \"e.h\") shows a file: its functions and classes with coordinates; segment=\"<coordinate>\" (e.g. \"e.h.31\") shows that code. ' +\n"
        "  'Several at once with a list: segment=[\"e.h.31.3\", \"e.h.31.13\"]. search=\"<word>\" with segment=\"<file coordinate>\" returns the lines containing it with their addresses. ' +\n"
        "  'A big block lists its parts: read the part you need. \"[off] ...\" is deactivated code. ' +\n"
        "  'CHANGING CODE TAKES TWO CALLS: 1) read_file(path=\"<project>\", edit=\"<coordinate>\") opens it: you get its current code and the actions. ' +\n"
        "  '2) read_file(path=\"<project>\", edit=\"<coordinate>\", action=\"<one action>\", content=\"<new code>\") applies the change. ' +\n"
        "  'Write content from column 0; it is indented for you. replace on a block (a function, loop, class ...) swaps the whole block. ' +\n"
        "  'Every change is checked and saved at once (a syntax error saves nothing: fix it and send it again). ' +\n"
        "  'A save closes the open segments of that file: open again for the next change. ' +\n"
        "  'path is always a project name. undo=true reverts the last saved change, undo=<1-10> that many. trace=true: what a file connects to, or a project data-flow map.';\n\n"
    ) + s[b:]
    s = rep(s, "    .describe('With edit: what to do with the segment, one of the edit.options from your read. Without edit: \"status\" lists open buffers.');\n",
            "    .describe('With edit: one of the actions listed when you opened the segment. Without edit: \"status\" lists open buffers.');\n", ef)
    s = rep(s, "    .describe('Step 2 of editing: the coordinate of the segment you read (e.g. \"e.h.31.21.1\"), with path, action (and content).');\n",
            "    .describe('The coordinate of the code to change (e.g. \"e.h.31.21.1\"). Alone (with path): opens it, showing its current code and the actions. With action (and content): applies the change.');\n", ef)
    ef.write_text(s)
    print("patched", ef)

# ------------------------------------------------------------------ sandbox read_file.js
rf = root / "sandbox_tools/read_file.js"
t = rf.read_text()
if "segmentList(" in t:
    print("read_file.js already patched")
else:
    t = rep(t, "import { withEditFlow } from './lib/edit_flow.js';",
            "import { withEditFlow, segmentList } from './lib/edit_flow.js';", rf)
    t = rep(t, "      const list = Array.isArray(args.segment) ? args.segment\n"
               "        : (typeof args.segment === 'string' && args.segment.includes(',') ? args.segment.split(',') : null);\n",
            "      const list = segmentList(args.segment);   // a real list, or one string holding a list\n", rf)
    t = rep(t, " Reading a segment unlocks it for editing.');", "');", rf)
    rf.write_text(t)
    print("patched", rf)
