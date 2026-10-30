#!/usr/bin/env python3
# Two-call editing, from Nemotron Nano 9B v2's failed run (WhatsApp-Chat-Exporter benchmark):
# 1) short edit tokens: the read returns e.g. "k7m2q"; the full token (project, coordinate, file, hash) stays on the
#    server per sandbox. Old long base64url tokens are still accepted.
# 2) forgiving arguments: {"action**: ": {"name": "replace", "content": ...}} -> action="replace", content=...;
#    any key that merely contains "action" / "content"; the action name trimmed and lowercased.
# 3) content cleaning: [coordinate] labels copied from the read display (only labels of the edited file) are removed
#    from every line, then common indentation. The result says what was cleaned.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
if "SHORT_TOKENS" in s:
    print("already patched"); sys.exit(0)
def rep(old, new):
    global s
    if s.count(old) != 1:
        print("ERROR anchor", s.count(old), repr(old[:90])); sys.exit(1)
    s = s.replace(old, new)

rep("function makeToken(ctx, jailedPath, coord, abs) {\n"
    "  const rel = (p) => path.relative(ctx.sandboxDir, p);\n"
    "  const body = { p: rel(jailedPath), c: String(coord), f: rel(abs), h: fileHash(abs) };\n"
    "  return Buffer.from(JSON.stringify(body)).toString('base64url');\n"
    "}\n",
    "// Short edit tokens: the model gets a 5-character id; the token body (project path, coordinate, file, content\n"
    "// hash) stays here, per sandbox. A restart forgets them, and the error then asks for a fresh read.\n"
    "const SHORT_TOKENS = new Map();\n"
    "const SHORT_TOKENS_MAX = 20000;\n"
    "const TOKEN_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';   // no l/o/0/1: easy to copy exactly\n"
    "function shortId() {\n"
    "  let id = '';\n"
    "  for (let i = 0; i < 5; i++) id += TOKEN_CHARS[Math.floor(Math.random() * TOKEN_CHARS.length)];\n"
    "  return id;\n"
    "}\n\n"
    "function makeToken(ctx, jailedPath, coord, abs) {\n"
    "  const rel = (p) => path.relative(ctx.sandboxDir, p);\n"
    "  const body = { p: rel(jailedPath), c: String(coord), f: rel(abs), h: fileHash(abs) };\n"
    "  let id = shortId();\n"
    "  while (SHORT_TOKENS.has(`${ctx.sandboxDir}|${id}`)) id = shortId();\n"
    "  SHORT_TOKENS.set(`${ctx.sandboxDir}|${id}`, body);\n"
    "  if (SHORT_TOKENS.size > SHORT_TOKENS_MAX) SHORT_TOKENS.delete(SHORT_TOKENS.keys().next().value);   // oldest first\n"
    "  return id;\n"
    "}\n")
rep("function readToken(ctx, token) {\n"
    "  try {\n"
    "    const b = JSON.parse(Buffer.from(String(token), 'base64url').toString('utf8'));\n",
    "function readToken(ctx, token) {\n"
    "  try {\n"
    "    const key = String(token).trim().replace(/^[\"'`]+|[\"'`]+$/g, '');\n"
    "    const b = SHORT_TOKENS.get(`${ctx.sandboxDir}|${key}`)\n"
    "      || JSON.parse(Buffer.from(key, 'base64url').toString('utf8'));   // earlier long tokens still work\n")

# forgiving arguments + content cleaning, at the start of runEdit
rep("async function runEdit(inner, args, ctx) {\n"
    "  const action = typeof args.action === 'string' ? args.action : '';\n",
    "// Small models mangle the call shape: {\"action**: \": {\"name\": \"replace\", \"content\": ...}}, Action, a nested\n"
    "// object. Understand those instead of rejecting them.\n"
    "function normalizeEditArgs(args) {\n"
    "  const a = { ...args };\n"
    "  const takeKey = (want) => {\n"
    "    if (a[want] !== undefined) return;\n"
    "    const k = Object.keys(a).find((x) => x !== want && x.toLowerCase().replace(/[^a-z_]/g, '').includes(want));\n"
    "    if (k) { a[want] = a[k]; delete a[k]; }\n"
    "  };\n"
    "  takeKey('action');\n"
    "  if (a.action && typeof a.action === 'object' && !Array.isArray(a.action)) {\n"
    "    const o = a.action;\n"
    "    a.action = o.name ?? o.action ?? o.type ?? o.verb;\n"
    "    for (const k of ['content', 'to', 'from']) if (a[k] === undefined && o[k] !== undefined) a[k] = o[k];\n"
    "  }\n"
    "  takeKey('content');\n"
    "  if (typeof a.action === 'string') a.action = a.action.trim().toLowerCase().replace(/[^a-z_]/g, '');\n"
    "  return a;\n"
    "}\n\n"
    "// Content copied from a read display: drop the [coordinate] labels of the edited file (only when the first\n"
    "// non-empty line starts with one, and only labels of that file), then the common indentation.\n"
    "function cleanContent(content, coord) {\n"
    "  if (typeof content !== 'string') return { content, cleaned: [] };\n"
    "  const cleaned = [];\n"
    "  let lines = content.replace(/\\r\\n/g, '\\n').split('\\n');\n"
    "  const fileCoord = String(coord).split(/\\.(?=\\d)/)[0];\n"
    "  const esc = fileCoord.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');\n"
    "  const label = /^\\d/.test(fileCoord) ? /^\\[\\d+(\\.\\d+)*\\] ?/ : new RegExp(`^\\\\[${esc}(\\\\.\\\\d+)*\\\\] ?`);\n"
    "  const first = lines.find((l) => l.trim() !== '');\n"
    "  if (first !== undefined && label.test(first)) {\n"
    "    lines = lines.map((l) => l.replace(label, ''));\n"
    "    cleaned.push('removed the [address] labels copied from the read (they are display only)');\n"
    "  }\n"
    "  const ind = lines.filter((l) => l.trim() !== '').map((l) => l.match(/^[ \\t]*/)[0].length);\n"
    "  const common = ind.length ? Math.min(...ind) : 0;\n"
    "  if (common > 0) {\n"
    "    lines = lines.map((l) => l.slice(Math.min(common, l.match(/^[ \\t]*/)[0].length)));\n"
    "    cleaned.push(`removed ${common} columns of common indentation (write from column 0; it is indented for you)`);\n"
    "  }\n"
    "  return { content: lines.join('\\n'), cleaned };\n"
    "}\n\n"
    "async function runEdit(inner, args, ctx) {\n"
    "  args = normalizeEditArgs(args);\n"
    "  const action = typeof args.action === 'string' ? args.action : '';\n")
rep("  const p = shownPath(ctx, t.path);\n",
    "  const p = shownPath(ctx, t.path);\n"
    "  const { content: cleanedContent, cleaned } = cleanContent(args.content, t.coord);\n"
    "  if (typeof args.content === 'string') args = { ...args, content: cleanedContent };\n")
p.write_text(s)
print("patched", p)
