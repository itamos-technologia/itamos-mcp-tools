#!/usr/bin/env python3
# Two-call editing by coordinate instead of a token (one wrong character in a token and the edit fails):
#   1) read_file(path="wce", segment="e.h.31.21.1")       -> the server records (project, coordinate) -> file hash
#   2) read_file(path="wce", edit="e.h.31.21.1", action="replace", content="...")
# Not read (or read in another project) -> "read it first" with the exact read call; file changed since the read ->
# the stale answer with a fresh read (as with tokens); otherwise the edit runs exactly as before. Short and long
# tokens are still accepted, but nothing the model sees mentions tokens any more.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
if "READS" in s:
    print("already patched"); sys.exit(0)
def rep(old, new, cnt=1):
    global s
    if s.count(old) != cnt:
        print("ERROR anchor", s.count(old), repr(old[:100])); sys.exit(1)
    s = s.replace(old, new)

# examples: path + coordinate
rep("const exEdit = (token, action) =>\n  `read_file(edit=${q(token)}, action=",
    "const exEdit = (handle, action, project) =>\n  `read_file(${project ? `path=${q(project)}, ` : ''}edit=${q(handle)}, action=")

# record reads in makeToken (called for every displayed segment read)
rep("  SHORT_TOKENS.set(`${ctx.sandboxDir}|${id}`, body);\n",
    "  SHORT_TOKENS.set(`${ctx.sandboxDir}|${id}`, body);\n"
    "  READS.set(`${ctx.sandboxDir}|${body.p}|${body.c}`, body);   // edit by coordinate: what was read, at which file state\n"
    "  if (READS.size > SHORT_TOKENS_MAX) READS.delete(READS.keys().next().value);\n")
rep("const SHORT_TOKENS = new Map();\n",
    "const SHORT_TOKENS = new Map();\n"
    "// Reads by (sandbox, project path, coordinate): an edit names the coordinate it read, and the recorded file hash\n"
    "// tells whether the file changed since. Forgotten on restart: the answer then asks for a fresh read.\n"
    "const READS = new Map();\n"
    "const COORD_RE = /^[a-z]+(\\.[a-z]+)*(\\.\\d+)*$/;\n")

# readToken: coordinate first, then the old tokens
rep("function readToken(ctx, token) {\n"
    "  try {\n"
    "    const key = String(token).trim().replace(/^[\"'`]+|[\"'`]+$/g, '');\n",
    "function readToken(ctx, token, args = {}) {\n"
    "  try {\n"
    "    const key = String(token).trim().replace(/^[\"'`]+|[\"'`]+$/g, '');\n"
    "    if (COORD_RE.test(key) && !SHORT_TOKENS.has(`${ctx.sandboxDir}|${key}`)) {\n"
    "      let b = null;\n"
    "      if (typeof args.path === 'string' && args.path) {\n"
    "        b = READS.get(`${ctx.sandboxDir}|${path.relative(ctx.sandboxDir, args.path)}|${key}`) || null;\n"
    "      } else {   // no path: fine when exactly one project has a read of this coordinate\n"
    "        const hits = [...READS.entries()].filter(([k]) => k.startsWith(`${ctx.sandboxDir}|`) && k.endsWith(`|${key}`));\n"
    "        if (hits.length === 1) b = hits[0][1];\n"
    "      }\n"
    "      if (!b) return { notRead: true, coord: key };\n"
    "      return { path: ctx.jailPath(b.p), coord: b.c, abs: ctx.jailPath(b.f), hash: b.h };\n"
    "    }\n")

# edit block after a read: no token, the coordinate is the handle
rep("    next: exEdit(token, opts[0]),\n",
    "    next: exEdit(coord, opts[0], shownPath(ctx, jailedPath)),\n")
rep("  out.edit = {\n    token,\n", "  out.edit = {\n")
rep("// Step 1, a read of one segment: the answer carries edit.token plus the actions\n",
    "// Step 1, a read of one segment: the answer carries the edit options (the coordinate is the handle) plus the actions\n")

# runEdit: coordinate-aware messages
rep("  const tokenEx = (act) => exEdit(args.edit, act || 'replace');\n",
    "  const proj = typeof args.path === 'string' && args.path ? shownPath(ctx, args.path) : '<project>';\n"
    "  const tokenEx = (act) => exEdit(args.edit, act || 'replace', proj);\n")
rep("  const t = readToken(ctx, args.edit);\n  if (!t) {\n",
    "  const t = readToken(ctx, args.edit, args);\n"
    "  if (t && t.notRead) {\n"
    "    return {\n"
    "      error: `You have not read ${t.coord}${proj !== '<project>' ? ` in ${proj}` : ''} yet (or the server restarted), so nothing was changed. `\n"
    "        + 'A segment can be edited only after you read it.',\n"
    "      example: [`1) ${exRead(proj, t.coord)}`, `2) ${exEdit(t.coord, EDIT_ACTIONS.includes(action) ? action : 'replace', proj)}`],\n"
    "    };\n"
    "  }\n"
    "  if (!t) {\n")
rep("      error: 'This edit token is not valid, so nothing was changed. Copy edit.token exactly as the read returned it.',\n"
    "      example: [`1) ${exRead('<project>', '<coordinate>')}`, `2) ${exEdit('<edit.token from step 1>', EDIT_ACTIONS.includes(action) ? action : 'replace')}`],\n",
    "      error: 'edit takes the coordinate of a segment you read (e.g. \"e.h.31.21.1\"), so nothing was changed.',\n"
    "      example: [`1) ${exRead(proj, '<coordinate>')}`, `2) ${exEdit('<that coordinate>', EDIT_ACTIONS.includes(action) ? action : 'replace', proj)}`],\n")
rep("'The file of this token no longer exists. Nothing was changed.'", "'This file no longer exists. Nothing was changed.'")
rep("      reason: 'The file changed after this token was made (every save uses up the tokens of that file). Below is the same address read again: check it is still the code you meant, then use its new edit.token.',\n",
    "      reason: 'The file changed after you read this segment (every save changes the file). Below is the same address read again: check it is still the code you meant, then edit it by its coordinate.',\n")
rep("'The segment of this token could not be read again. Nothing was changed.'", "'This segment could not be read again. Nothing was changed.'")
rep("`Nothing was saved and the file is unchanged, so this token still works. Fix the content and send it again: ${tokenEx(action)}`",
    "`Nothing was saved and the file is unchanged. Fix the content and send it again: ${tokenEx(action)}`")
# the two older-parameter hints
s = s.replace("exEdit('<edit.token from step 1>', action)", "exEdit('<coordinate from step 1>', action, '<project>')")
s = s.replace("exEdit('<edit.token from step 1>', act)", "exEdit('<coordinate from step 1>', act, '<project>')")

# description + schema
rep("'EDITING TAKES TWO CALLS. 1) Read the segment: read_file(path=\"<project>\", segment=\"<coordinate>\"); the answer has edit.token and edit.options. ' +\n"
    "  '2) read_file(edit=\"<that token>\", action=\"<one option>\", content=\"<new code>\"). ' +\n",
    "'EDITING TAKES TWO CALLS. 1) Read the segment: read_file(path=\"<project>\", segment=\"<coordinate>\"); the answer lists edit.options. ' +\n"
    "  '2) Edit it by the same coordinate: read_file(path=\"<project>\", edit=\"<coordinate>\", action=\"<one option>\", content=\"<new code>\"). ' +\n"
    "  'A segment can be edited only after you read it, and read again after each save. ' +\n")
rep("'(a syntax error saves nothing and the token stays valid); after a save, read again before the next edit. ' +\n",
    "'(a syntax error saves nothing: fix the content and send it again); after a save, read again before the next edit. ' +\n")
rep("    .describe('Step 2 of editing: the edit.token from your read of that segment. Send it with action (and content).');\n",
    "    .describe('Step 2 of editing: the coordinate of the segment you read (e.g. \"e.h.31.21.1\"), with path, action (and content).');\n")
p.write_text(s)
print("patched", p)
