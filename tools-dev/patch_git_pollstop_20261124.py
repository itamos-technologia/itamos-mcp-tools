#!/usr/bin/env python3
"""GIT_POLLSTOP_20261124 (Konstantinos): the card's polling must end when there is nothing left to watch.
- engine: no clone job (e.g. after a restart) -> a final state (phase failed, "no clone is running"), so every
  card stops, also old ones cached in open chats (they stop on done / failed)
- card: stop after 5 failed polls in a row, on an answer without a state, and after 45 min; pause while the
  page is hidden and resume when it is visible again
Backups *.bak-pollstop-20261124. Every replacement must match exactly once."""
import os, shutil, sys

ROOT = "/tank/projects/mcp-sandbox-public"
TAG = "bak-pollstop-20261124"


def patch(rel, reps):
    p = os.path.join(ROOT, rel)
    s = open(p).read()
    if "GIT_POLLSTOP_20261124" in s:
        sys.exit(f"{rel}: already patched")
    for old, new in reps:
        n = s.count(old)
        if n != 1:
            sys.exit(f"{rel}: {n} matches for:\n{old[:300]}")
        s = s.replace(old, new)
    shutil.copy2(p, f"{p}.{TAG}")
    open(p, "w").write(s)
    print("patched", rel)


patch("sandbox_tools/lib/git_engine.js", [
("""        if (!job) return { content: [{ type: 'text', text: 'No clone has been started in this sandbox yet.' }] };
""", """        // GIT_POLLSTOP_20261124: a final state, so a card still polling (e.g. after a restart) stops
        if (!job) return { content: [{ type: 'text', text: 'No clone is running in this sandbox.' }],
                           structuredContent: { view: 'clone', phase: 'failed', error: 'No clone is running here any more (the sandbox was restarted, or the clone ended earlier).' } };
"""),
])

patch("ui/clone-progress.html", [
("""  let live = false;
  async function poll() {
    if (!live || finished) return;
    try {
      const res = await request('tools/call', { name: 'git_progress', arguments: {} });
      if (res && res.structuredContent) renderClone(res.structuredContent);
    } catch (e) { /* host refused or transient error: try again next tick */ }
    if (live && !finished) pollTimer = setTimeout(poll, 2000);
  }
""", """  let live = false;
  // GIT_POLLSTOP_20261124: polling ends when there is nothing left to watch: done / failed, an answer without
  // a state, 5 failed polls in a row, or 45 minutes; it pauses while the page is hidden
  let pollErrors = 0, pollStart = 0;
  const POLL_MAX_ERRORS = 5, POLL_MAX_MS = 45 * 60 * 1000;
  function endPolling() { live = false; stopPolling(); }
  async function poll() {
    pollTimer = null;
    if (!live || finished) return;
    if (Date.now() - pollStart > POLL_MAX_MS) return endPolling();
    if (document.hidden) return;                 // resumed by the visibilitychange listener
    try {
      const res = await request('tools/call', { name: 'git_progress', arguments: {} });
      if (!res || !res.structuredContent) return endPolling();
      pollErrors = 0;
      renderClone(res.structuredContent);
    } catch (e) {
      if (++pollErrors >= POLL_MAX_ERRORS) return endPolling();
    }
    if (live && !finished) pollTimer = setTimeout(poll, 2000);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && live && !finished && !pollTimer) pollTimer = setTimeout(poll, 300);
  });
"""),
("""  function startPolling() { if (!pollTimer && !finished) pollTimer = setTimeout(poll, 1500); }
""", """  function startPolling() { if (!pollTimer && !finished) { if (!pollStart) pollStart = Date.now(); pollTimer = setTimeout(poll, 1500); } }
"""),
])
