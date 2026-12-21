#!/usr/bin/env python3
"""Widget debug, 2026-11-20 (b).
- git.js: also set the flat legacy key _meta["ui/resourceUri"] (older MCP Apps hosts read that one).
- server-sandbox.js: log each MCP method (and the uri of resources/read) so we see whether claude.ai fetches the view.
Backups *.bak-widgetdbg-20261120."""
import os, sys, shutil
R = "/tank/projects/mcp-sandbox-public"
def patch(path, edits, marker):
    t = open(path, encoding="utf-8").read()
    if marker in t: print("already applied:", path); return
    for old, new in edits:
        n = t.count(old)
        if n != 1: sys.exit(f"ANCHOR FAIL ({n}x) in {path}: {old[:80]!r}")
        t = t.replace(old, new)
    bak = path + ".bak-widgetdbg-20261120"
    if not os.path.exists(bak): shutil.copy2(path, bak)
    tmp = path + ".tmp_patch"; open(tmp, "w", encoding="utf-8").write(t); os.replace(tmp, path)
    print("patched:", path)

patch(f"{R}/sandbox_tools/git.js", [
("  _meta: { ui: { resourceUri: 'ui://itamos-sandbox/clone-progress.html' } },\n",
 "  // WIDGET_DBG_20261120: flat legacy key too, for hosts on the older draft\n"
 "  _meta: { ui: { resourceUri: 'ui://itamos-sandbox/clone-progress.html' }, 'ui/resourceUri': 'ui://itamos-sandbox/clone-progress.html' },\n"),
], "WIDGET_DBG_20261120")

patch(f"{R}/server-sandbox.js", [
("    await loadTools(server, who);\n    registerUiResources(server);\n",
 "    // WIDGET_DBG_20261120: which MCP methods arrive (to see if the host reads the ui:// view)\n"
 "    try {\n"
 "      const msgs = Array.isArray(req.body) ? req.body : [req.body];\n"
 "      for (const m of msgs) if (m && m.method) {\n"
 "        const extra = m.method === 'resources/read' ? ` ${m.params && m.params.uri}`\n"
 "          : m.method === 'tools/call' ? ` ${m.params && m.params.name}:${m.params && m.params.arguments && m.params.arguments.action}`\n"
 "          : m.method === 'initialize' ? ` caps=${JSON.stringify((m.params && m.params.capabilities) || {}).slice(0, 300)}` : '';\n"
 "        console.log(`[MCP] ${m.method}${extra}`);\n"
 "      }\n"
 "    } catch {}\n"
 "    await loadTools(server, who);\n    registerUiResources(server);\n"),
], "WIDGET_DBG_20261120")
