#!/usr/bin/env python3
"""GIT_JOBID_20261124 (Konstantinos): a finished clone is a permanent, unique card.
- engine: every clone gets an id; finished clones (final card state) are kept in data/git_clone_history.jsonl,
  which survives restarts and sandbox resets (last 2000); "job" with a jobId answers from the live job or the
  history, else phase "unknown" (the card keeps its last frame, no error)
- git_progress takes the jobId
- card v5: keeps the jobId of its result; a stored final result is drawn once and never polls; polls ask for
  their own clone; "unknown" ends polling quietly; the forced final refresh only follows a live run
Backups *.bak-jobid-20261124. Every replacement must match exactly once."""
import os, shutil, sys

ROOT = "/tank/projects/mcp-sandbox-public"
TAG = "bak-jobid-20261124"


def patch(rel, reps):
    p = os.path.join(ROOT, rel)
    s = open(p).read()
    if "GIT_JOBID_20261124" in s:
        sys.exit(f"{rel}: already patched")
    for old, new in reps:
        n = s.count(old)
        if n != 1:
            sys.exit(f"{rel}: {n} matches for:\n{old[:300]}")
        s = s.replace(old, new)
    shutil.copy2(p, f"{p}.{TAG}")
    open(p, "w").write(s)
    print("patched", rel)


# ------------------------------------------------------------------ engine
patch("sandbox_tools/lib/git_engine.js", [
("""import { promisify } from 'util';
""", """import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
"""),
("""const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
""", """const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GIT_JOBID_20261124: every clone has an id; the final card state of finished clones is kept here, so a card in
// the chat shows its own clone's end state for good (restarts and sandbox resets included). Last HISTORY_MAX.
const HISTORY_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'git_clone_history.jsonl');
const HISTORY_MAX = 2000;
const history = new Map();       // jobId -> { jobId, at, text, isError, structuredContent }
(function loadHistory() {
  let lines = [];
  try { lines = fs.readFileSync(HISTORY_FILE, 'utf8').split('\\n').filter(Boolean); } catch { return; }
  for (const ln of lines) { try { const e = JSON.parse(ln); if (e && e.jobId) history.set(e.jobId, e); } catch {} }
  while (history.size > HISTORY_MAX) history.delete(history.keys().next().value);
  if (lines.length > 2 * HISTORY_MAX) {          // compact the file to the kept entries
    try { fs.writeFileSync(HISTORY_FILE, [...history.values()].map((e) => JSON.stringify(e)).join('\\n') + '\\n'); } catch {}
  }
})();
function rememberJob(job, sandboxDir) {
  const r = jobReport(job, sandboxDir);
  const e = { jobId: job.id, at: Date.now(), text: r.content[0].text, isError: !!r.isError, structuredContent: r.structuredContent };
  history.set(job.id, e);
  while (history.size > HISTORY_MAX) history.delete(history.keys().next().value);
  try { fs.appendFileSync(HISTORY_FILE, JSON.stringify(e) + '\\n'); } catch (err) { console.error(`[git] clone history not saved: ${err.message}`); }
}
"""),
("""  const job = { phase: 'cloning', step: 'Starting', pct: null, started: Date.now(), label, result: null, error: null,
""", """  const job = { id: crypto.randomUUID(), phase: 'cloning', step: 'Starting', pct: null, started: Date.now(), label, result: null, error: null,
"""),
("""    } finally {
      clearInterval(keepAlive);
""", """    } finally {
      clearInterval(keepAlive);
      try { rememberJob(job, sandboxDir); } catch (err) { console.error(`[git] clone history: ${err.message}`); }
"""),
("""    view: 'clone',
    repo: job.repo, phase: job.phase, step: job.step, pct: job.pct,
""", """    view: 'clone', jobId: job.id,
    repo: job.repo, phase: job.phase, step: job.step, pct: job.pct,
"""),
("""      if (args.action === 'job') {
""", """      if (args.action === 'job' && args.jobId) {     // GIT_JOBID_20261124: this card's own clone
        const live = jobs.get(sandboxDir);
        if (live && live.id === args.jobId) return jobReport(live, sandboxDir);
        const h = history.get(args.jobId);
        if (h) return { ...(h.isError ? { isError: true } : {}), content: [{ type: 'text', text: h.text }], structuredContent: h.structuredContent };
        return { content: [{ type: 'text', text: 'Unknown clone.' }], structuredContent: { view: 'clone', jobId: args.jobId, phase: 'unknown' } };
      }
      if (args.action === 'job') {
"""),
])

# ------------------------------------------------------------------ git_progress
patch("sandbox_tools/git_progress.js", [
("""import engine from './lib/git_engine.js';
""", """import { z } from 'zod';
import engine from './lib/git_engine.js';
// GIT_JOBID_20261124: the card asks for its own clone by id
"""),
("""  schema: {},
  async handler(args, ctx) {
    return engine.handler({ action: 'job' }, ctx);
""", """  schema: { jobId: z.string().optional().describe('id of the clone the card shows') },
  async handler(args, ctx) {
    return engine.handler({ action: 'job', jobId: args && args.jobId }, ctx);
"""),
])

# ------------------------------------------------------------------ card v5
patch("ui/clone-progress.html", [
("""  function renderClone(s) {
""", """  // GIT_JOBID_20261124: the card's own clone; sawRunning = this card watched a live run (forced final refresh)
  let jobId = null, sawRunning = false;
  function renderClone(s) {
    if (s.jobId) jobId = s.jobId;
    if (s.phase === 'cloning' || s.phase === 'scanning') sawRunning = true;
"""),
("""      if (!finished) { finished = true; stopPolling(); setTimeout(finalRefresh, 1000); }
""", """      if (!finished) { finished = true; stopPolling(); if (sawRunning) setTimeout(finalRefresh, 1000); }
"""),
("""      const res = await request('tools/call', { name: 'git_progress', arguments: {} });
      const s = res && res.structuredContent;
      if (s && (s.phase === 'done' || s.phase === 'failed')) renderClone(s);
""", """      const res = await request('tools/call', { name: 'git_progress', arguments: jobId ? { jobId } : {} });
      const s = res && res.structuredContent;
      if (s && (s.phase === 'done' || s.phase === 'failed')) renderClone(s);
"""),
("""      const res = await request('tools/call', { name: 'git_progress', arguments: {} });
      if (!res || !res.structuredContent) return endPolling();
""", """      const res = await request('tools/call', { name: 'git_progress', arguments: jobId ? { jobId } : {} });
      if (!res || !res.structuredContent || res.structuredContent.phase === 'unknown') return endPolling();
"""),
])

# ------------------------------------------------------------------ URI v5
patch("sandbox_tools/git.js", [
("const VIEW_URI = 'ui://itamos-sandbox/clone-progress-v4.html';   // v4: GIT_FINALFRAME_20261124\n",
 "const VIEW_URI = 'ui://itamos-sandbox/clone-progress-v5.html';   // v5: GIT_JOBID_20261124\n"),
])
patch("server-sandbox.js", [
("const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress-v4.html';   // v4: GIT_FINALFRAME_20261124\n",
 "const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress-v5.html';   // v5: GIT_JOBID_20261124\n"
 "const CLONE_PROGRESS_URI_V4 = 'ui://itamos-sandbox/clone-progress-v4.html';\n"),
("    for (const [name, uri] of [['clone-progress-v4', CLONE_PROGRESS_URI], ['clone-progress-v3', CLONE_PROGRESS_URI_V3],\n",
 "    for (const [name, uri] of [['clone-progress-v5', CLONE_PROGRESS_URI], ['clone-progress-v4', CLONE_PROGRESS_URI_V4],\n"
 "                               ['clone-progress-v3', CLONE_PROGRESS_URI_V3],\n"),
])
