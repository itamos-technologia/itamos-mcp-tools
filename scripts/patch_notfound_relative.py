#!/usr/bin/env python3
# notFoundHelp: the server hands the tool absolute sandbox paths. Strip the slot prefix first, so the answer echoes
# what the model sent (never a sandbox path) and a coordinate sent as path ("e.h") is recognised.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/read_file.js"
s = p.read_text()
old = ("  const sent = String(args?.path ?? '');\n"
       "  const slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir || '';\n")
new = ("  const slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir || '';\n"
       "  let sent = String(args?.path ?? '');\n"
       "  if (slot && (sent === slot || sent.startsWith(slot + '/'))) sent = sent.slice(slot.length + 1);   // what the model sent\n")
if "what the model sent" in s:
    print("already patched"); sys.exit(0)
if s.count(old) != 1:
    print("ERROR anchor", s.count(old)); sys.exit(1)
p.write_text(s.replace(old, new))
print("patched", p)
