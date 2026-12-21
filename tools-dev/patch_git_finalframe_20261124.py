#!/usr/bin/env python3
"""GIT_FINALFRAME_20261124 (Konstantinos): the card stopped polling in the same instant it drew "done", while the
bars were still animating (transition .5s), so the last frame could stay short of the end.
Now: on done / failed draw the final state without animation, one forced refresh ~1 s later (poll + draw again),
then the polling ends. Card URI v4 (hosts cache views per URI); v3 / v2 / v1 stay registered.
Backups *.bak-finalframe-20261124. Every replacement must match exactly once."""
import os, shutil, sys

ROOT = "/tank/projects/mcp-sandbox-public"
TAG = "bak-finalframe-20261124"


def patch(rel, reps):
    p = os.path.join(ROOT, rel)
    s = open(p).read()
    if "GIT_FINALFRAME_20261124" in s:
        sys.exit(f"{rel}: already patched")
    for old, new in reps:
        n = s.count(old)
        if n != 1:
            sys.exit(f"{rel}: {n} matches for:\n{old[:300]}")
        s = s.replace(old, new)
    shutil.copy2(p, f"{p}.{TAG}")
    open(p, "w").write(s)
    print("patched", rel)


patch("ui/clone-progress.html", [
("""  .fill { height: 100%; width: 0%; background: var(--bar); border-radius: 4px; transition: width .5s ease; }
""", """  .fill { height: 100%; width: 0%; background: var(--bar); border-radius: 4px; transition: width .5s ease; }
  .final .fill { transition: none; }   /* GIT_FINALFRAME_20261124: the end state is drawn at once */
"""),
("""    if (s.phase === 'done' || s.phase === 'failed') { finished = true; stopPolling(); }
    reportSize();
  }
""", """    // GIT_FINALFRAME_20261124: end state at once (no animation), one forced refresh ~1 s later, then stop
    if (s.phase === 'done' || s.phase === 'failed') {
      app.classList.add('final');
      if (!finished) { finished = true; stopPolling(); setTimeout(finalRefresh, 1000); }
    }
    reportSize();
  }
  async function finalRefresh() {
    try {
      const res = await request('tools/call', { name: 'git_progress', arguments: {} });
      const s = res && res.structuredContent;
      if (s && (s.phase === 'done' || s.phase === 'failed')) renderClone(s);
    } catch (e) { /* the frame drawn at done stays */ }
    live = false;
    reportSize();
  }
"""),
])

patch("sandbox_tools/git.js", [
("const VIEW_URI = 'ui://itamos-sandbox/clone-progress-v3.html';   // v3: GIT_POLLSTOP_20261124\n",
 "const VIEW_URI = 'ui://itamos-sandbox/clone-progress-v4.html';   // v4: GIT_FINALFRAME_20261124\n"),
])

patch("server-sandbox.js", [
("const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress-v3.html';   // v3: GIT_POLLSTOP_20261124\n",
 "const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress-v4.html';   // v4: GIT_FINALFRAME_20261124\n"
 "const CLONE_PROGRESS_URI_V3 = 'ui://itamos-sandbox/clone-progress-v3.html';\n"),
("    for (const [name, uri] of [['clone-progress-v3', CLONE_PROGRESS_URI], ['clone-progress-v2', CLONE_PROGRESS_URI_V2],\n",
 "    for (const [name, uri] of [['clone-progress-v4', CLONE_PROGRESS_URI], ['clone-progress-v3', CLONE_PROGRESS_URI_V3],\n"
 "                               ['clone-progress-v2', CLONE_PROGRESS_URI_V2],\n"),
])
