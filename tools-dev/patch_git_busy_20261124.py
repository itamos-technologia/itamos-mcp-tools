#!/usr/bin/env python3
"""GIT_BUSY_20261124 (Konstantinos): the clone runs in the background and the git tool rejects every command
until the running clone + mapping is done; the model gets no progress action any more (its progress calls drew
empty cards). The card polls an app-only tool git_progress instead.

Files: sandbox_tools/git.js, sandbox_tools/lib/git_engine.js, ui/clone-progress.html (backups *.bak-busy-20261124),
new sandbox_tools/git_progress.js. Every replacement must match exactly once. Needs a server restart to load.
"""
import os, shutil, sys

ROOT = "/tank/projects/mcp-sandbox-public"
TAG = "bak-busy-20261124"


def patch(rel, reps):
    p = os.path.join(ROOT, rel)
    s = open(p).read()
    if "GIT_BUSY_20261124" in s:
        sys.exit(f"{rel}: already patched")
    for old, new in reps:
        n = s.count(old)
        if n != 1:
            sys.exit(f"{rel}: {n} matches for:\n{old[:300]}")
        s = s.replace(old, new)
    shutil.copy2(p, f"{p}.{TAG}")
    open(p, "w").write(s)
    print("patched", rel)


# ---------------------------------------------------------------- git.js (the visible tool)
patch("sandbox_tools/git.js", [
("""//   progress -> plain text for the AI; the view collapses to nothing
// The clone view polls this tool with action "progress" itself.
""", """// GIT_BUSY_20261124: while a clone or its mapping runs, every git command is rejected with the clone's state
// (the card shows live progress instead of an empty frame); there is no progress action for the AI any more.
// The view polls the app-only tool git_progress (sandbox_tools/git_progress.js).
"""),
("""  description: 'Git inside your sandbox. clone pulls a repo and maps it into a project; read_file(path="<project>") shows it when done. '
    + 'The user sees a live progress card for the clone, so do not poll in a loop: if you need to know, call action "progress" (shows no card), at most every few tens of seconds, and never start the clone again. '
    + 'status lists changed files; commit saves your work. clone defaults to the sandbox root when dir is omitted; pass the same dir to status/commit afterwards.',
""", """  description: 'Git inside your sandbox. clone pulls a repo and maps it into a project in the background; the user sees its live progress card. '
    + 'While a clone or its mapping runs, this tool rejects every command (busy): do other work meanwhile and do not poll; '
    + 'it accepts commands again when the clone is done, and read_file(path="<project>") shows the project once it is mapped. '
    + 'status lists changed files; commit saves your work. clone defaults to the sandbox root when dir is omitted; pass the same dir to status/commit afterwards.',
"""),
("""    action:  z.enum(['clone', 'progress', 'status', 'commit']).describe('clone = pull and map a repo; progress = state of the running clone (no card); status = changed files; commit = save your work'),
""", """    action:  z.enum(['clone', 'status', 'commit']).describe('clone = pull and map a repo (runs in the background); status = changed files; commit = save your work'),
"""),
("""    const action = args.action;
    if (action === 'progress') return engine.handler({ action: 'job' }, ctx);
    if (action === 'clone') return engine.handler(args, ctx);
""", """    const action = args.action;
    // busy: a clone or its mapping is running -> reject, with its state for the card
    const cur = await engine.handler({ action: 'job' }, ctx);
    const st = cur && cur.structuredContent;
    if (st && (st.phase === 'cloning' || st.phase === 'scanning')) {
      return { isError: true, structuredContent: st,
               content: [{ type: 'text', text: `Busy: git accepts no commands until the running clone is done. ${textOf(cur)}` }] };
    }
    if (action === 'clone') return engine.handler(args, ctx);
"""),
])

# ---------------------------------------------------------------- git_engine.js (texts the AI reads)
patch("sandbox_tools/lib/git_engine.js", [
("""    text = `Cloning into ${job.label}: ${job.step}${job.pct !== null ? ` ${job.pct}%` : ''}${job.speed ? ` at ${job.speed}` : ''} (${since(job.started)}s so far). `
      + 'Still working, not stuck. The user sees live progress. To check it yourself call git action "progress" (no card), not in a tight loop; do not start the clone again.';
""", """    // GIT_BUSY_20261124: no progress action for the AI; git rejects commands until the job is done
    text = `Cloning into ${job.label}: ${job.step}${job.pct !== null ? ` ${job.pct}%` : ''}${job.speed ? ` at ${job.speed}` : ''} (${since(job.started)}s so far). `
      + 'It runs in the background and the user sees its live progress card. Do other work meanwhile; git rejects commands until it is done.';
"""),
("""    text = `Clone finished; now mapping the repository${job.scanTotal ? ` (${job.scanDone}/${job.scanTotal} files)` : ''} (${since(job.scanStarted)}s so far). `
      + 'Still working, not stuck. The user sees live progress. To check it yourself call git action "progress" (no card), not in a tight loop.';
""", """    text = `Clone finished; now mapping the repository${job.scanTotal ? ` (${job.scanDone}/${job.scanTotal} files)` : ''} (${since(job.scanStarted)}s so far). `
      + 'It runs in the background and the user sees its live progress card. Do other work meanwhile; git rejects commands until it is done.';
"""),
])

# ---------------------------------------------------------------- the card
patch("ui/clone-progress.html", [
("""  async function poll() {
    if (mode !== 'clone' || finished) return;
    try {
      const res = await request('tools/call', { name: 'git', arguments: { action: 'progress' } });
      if (res && res.structuredContent) renderClone(res.structuredContent);
    } catch (e) { /* host refused or transient error: try again next tick */ }
    if (mode === 'clone' && !finished) pollTimer = setTimeout(poll, 2000);
  }
""", """  // GIT_BUSY_20261124: any card showing a running clone (the clone call itself, or a command git rejected as
  // busy) polls the app-only tool git_progress until the clone is done
  let live = false;
  async function poll() {
    if (!live || finished) return;
    try {
      const res = await request('tools/call', { name: 'git_progress', arguments: {} });
      if (res && res.structuredContent) renderClone(res.structuredContent);
    } catch (e) { /* host refused or transient error: try again next tick */ }
    if (live && !finished) pollTimer = setTimeout(poll, 2000);
  }
"""),
("""        render(s);
        if (mode === 'clone' && s && (s.phase === 'cloning' || s.phase === 'scanning')) startPolling();
""", """        render(s);
        if (s && (s.view === 'clone' || (!s.view && s.phase)) && (s.phase === 'cloning' || s.phase === 'scanning')) {
          live = true; startPolling();
        }
"""),
("""        stopPolling(); mode = null;
""", """        stopPolling(); mode = null; live = false;
"""),
])

# ---------------------------------------------------------------- git_progress.js (new, app-only)
gp = os.path.join(ROOT, "sandbox_tools/git_progress.js")
if os.path.exists(gp):
    sys.exit("git_progress.js exists")
open(gp, "w").write("""import engine from './lib/git_engine.js';

// GIT_BUSY_20261124: the git card's own progress poll. App-only (MCP Apps visibility "app"): hosts that follow the
// spec do not offer it to the model; it has no view of its own, so a call never draws a card.
export default {
  name: 'git_progress',
  _meta: { ui: { visibility: ['app'] } },
  description: 'Progress of the running clone, for the git progress card only. Do not call it: git reports busy until the clone is done.',
  schema: {},
  async handler(args, ctx) {
    return engine.handler({ action: 'job' }, ctx);
  },
};
""")
print("written sandbox_tools/git_progress.js")
