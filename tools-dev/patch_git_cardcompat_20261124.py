#!/usr/bin/env python3
"""GIT_CARDV2_20261124: hosts cache an MCP Apps view per URI, so a card loaded before GIT_BUSY_20261124 kept
polling git action "progress" (removed) and its bar stood still.
1. the view gets a versioned URI (clone-progress-v2.html): changed card code = new URI = no stale copy
2. git accepts the legacy "progress" call of cards already loaded in open chats (no busy rejection); the action
   is no longer offered to the model (schema: string, description lists clone / status / commit only)
Backups *.bak-cardv2-20261124. Every replacement must match exactly once."""
import os, shutil, sys

ROOT = "/tank/projects/mcp-sandbox-public"
TAG = "bak-cardv2-20261124"


def patch(rel, reps):
    p = os.path.join(ROOT, rel)
    s = open(p).read()
    if "GIT_CARDV2_20261124" in s:
        sys.exit(f"{rel}: already patched")
    for old, new in reps:
        n = s.count(old)
        if n != 1:
            sys.exit(f"{rel}: {n} matches for:\n{old[:300]}")
        s = s.replace(old, new)
    shutil.copy2(p, f"{p}.{TAG}")
    open(p, "w").write(s)
    print("patched", rel)


patch("sandbox_tools/git.js", [
("const VIEW_URI = 'ui://itamos-sandbox/clone-progress.html';\n",
 "// GIT_CARDV2_20261124: versioned view URI - hosts cache a view per URI, so changed card code needs a new one\n"
 "const VIEW_URI = 'ui://itamos-sandbox/clone-progress-v2.html';\n"),
("""    action:  z.enum(['clone', 'status', 'commit']).describe('clone = pull and map a repo (runs in the background); status = changed files; commit = save your work'),
""", """    // GIT_CARDV2_20261124: a string, so the legacy "progress" poll of cards loaded before 2026-11-24 still validates
    action:  z.string().describe('clone = pull and map a repo (runs in the background); status = changed files; commit = save your work'),
"""),
("""    const action = args.action;
""", """    const action = args.action;
    // GIT_CARDV2_20261124: legacy poll of an older cached card (its bar would stand still otherwise)
    if (action === 'progress') return engine.handler({ action: 'job' }, ctx);
    if (!['clone', 'status', 'commit'].includes(action)) {
      return { isError: true, content: [{ type: 'text', text: `unknown action: ${action} (clone, status or commit)` }] };
    }
"""),
])

patch("server-sandbox.js", [
("const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress.html';\n",
 "// GIT_CARDV2_20261124: versioned (hosts cache views per URI); the v1 URI stays registered for open chats\n"
 "const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress-v2.html';\n"
 "const CLONE_PROGRESS_URI_V1 = 'ui://itamos-sandbox/clone-progress.html';\n"),
])
# register both URIs (the v1 one for hosts that still ask for it), same view code
p = os.path.join(ROOT, "server-sandbox.js")
s = open(p).read()
a = """    server.registerResource('clone-progress', CLONE_PROGRESS_URI,
      { title: 'Git', description: 'Clone and mapping progress, status and commit results of the git tool', mimeType: 'text/html;profile=mcp-app' },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: _cloneProgressHtml,
                                    _meta: { ui: { prefersBorder: false } } }] }));
"""
b = """    for (const [name, uri] of [['clone-progress-v2', CLONE_PROGRESS_URI], ['clone-progress', CLONE_PROGRESS_URI_V1]]) {
      server.registerResource(name, uri,
        { title: 'Git', description: 'Clone and mapping progress, status and commit results of the git tool', mimeType: 'text/html;profile=mcp-app' },
        async (u) => ({ contents: [{ uri: u.href, mimeType: 'text/html;profile=mcp-app', text: _cloneProgressHtml,
                                      _meta: { ui: { prefersBorder: false } } }] }));
    }
"""
assert s.count(a) == 1, s.count(a)
open(p, "w").write(s.replace(a, b))
print("server-sandbox.js: both view URIs registered")
