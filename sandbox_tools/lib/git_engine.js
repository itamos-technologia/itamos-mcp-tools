import { z } from 'zod';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { isPrivateGitUrl } from '../../private_git_gate.js';   // GIT_PUSH_20261124

const execFileAsync = promisify(execFile);

// ── Background clone jobs ───────────────────────────────────────────────────────
// One job per sandbox: the clone (reporting git's own progress), then an
// automatic master_architect scan through ctx.scanRepo. Small repos finish
// within QUICK_WAIT_MS and get the final result straight away; bigger ones
// reply at once and the AI checks progress with action "job".
const jobs = new Map();          // sandboxDir → job
const QUICK_WAIT_MS = 5000;
const CLONE_TIMEOUT_MS = 1800000;   // SLOTS10_20261124: 30 min (was 120 s with 2 GB slots); slots are 100 GB now
const forgetHooks = globalThis.__sandboxForgetHooks;
const forgetJob = (dir) => jobs.delete(dir);
if (forgetHooks?.add) forgetHooks.add(forgetJob); else if (forgetHooks?.push) forgetHooks.push(forgetJob);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GIT_JOBID_20261124: every clone has an id; the final card state of finished clones is kept here, so a card in
// the chat shows its own clone's end state for good (restarts and sandbox resets included). Last HISTORY_MAX.
const HISTORY_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'git_clone_history.jsonl');
const HISTORY_MAX = 2000;
const history = new Map();       // jobId -> { jobId, at, text, isError, structuredContent }
(function loadHistory() {
  let lines = [];
  try { lines = fs.readFileSync(HISTORY_FILE, 'utf8').split('\n').filter(Boolean); } catch { return; }
  for (const ln of lines) { try { const e = JSON.parse(ln); if (e && e.jobId) history.set(e.jobId, e); } catch {} }
  while (history.size > HISTORY_MAX) history.delete(history.keys().next().value);
  if (lines.length > 2 * HISTORY_MAX) {          // compact the file to the kept entries
    try { fs.writeFileSync(HISTORY_FILE, [...history.values()].map((e) => JSON.stringify(e)).join('\n') + '\n'); } catch {}
  }
})();
function rememberJob(job, sandboxDir) {
  const r = jobReport(job, sandboxDir);
  const e = { jobId: job.id, at: Date.now(), text: r.content[0].text, isError: !!r.isError, structuredContent: r.structuredContent };
  history.set(job.id, e);
  while (history.size > HISTORY_MAX) history.delete(history.keys().next().value);
  try { fs.appendFileSync(HISTORY_FILE, JSON.stringify(e) + '\n'); } catch (err) { console.error(`[git] clone history not saved: ${err.message}`); }
}
// Never show internal server paths to users.
const hidePaths = (text, sandboxDir) => String(text).split(sandboxDir).join('.');

// PROGRESS_WIDGET_20261120: "owner/repo" (or the last path part) for the progress widget
function repoName(url) {
  const s = String(url).replace(/\.git$/i, '').replace(/\/+$/, '');
  const m = s.match(/[:/]([^/:]+\/[^/:]+)$/);
  return m ? m[1] : s.split(/[/:]/).pop();
}

function startCloneJob(sandboxDir, url, dest, label, scanLabel, ctx) {
  const job = { id: crypto.randomUUID(), phase: 'cloning', step: 'Starting', pct: null, started: Date.now(), label, result: null, error: null,
                repo: repoName(url), scanStage: null, scanDone: 0, scanTotal: 0, files: 0 };
  const keepAlive = setInterval(() => { try { ctx.touch?.(); } catch {} }, 30000);
  job.done = (async () => {
    try {
      // core.symlinks=false: symlinks in the repo are checked out as plain
      // text files holding the link target, so a cloned repo can never plant
      // a link that points out of the sandbox.
      await new Promise((resolve, reject) => {
        const child = spawn('git', ['-c', 'core.symlinks=false', 'clone', '--progress', '--depth=1', '--', url, dest],
                            // GIT_LFS_20261124: LFS files stay pointer files - no LFS download (a plain git server has none, and the
                            // binaries are not needed to read code); without it the checkout of an LFS repo aborts
                            { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' } });
        let tail = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), CLONE_TIMEOUT_MS);
        child.stderr.on('data', (d) => {
          tail = (tail + d.toString()).slice(-2000);
          const m = [...tail.matchAll(/(Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files)[^:\r\n]*:\s+(\d+)%/g)].pop();
          if (m) { job.step = m[1]; job.pct = Number(m[2]); }
          // GIT_SPEED_20261121: "Receiving objects:  45% (450/1000), 12.30 MiB | 5.20 MiB/s" -> size + speed for the clone bar
          const r = [...tail.matchAll(/Receiving objects:[^,\r\n]*,\s*([\d.]+ (?:bytes|[KMG]iB))\s*\|\s*([\d.]+ (?:bytes|[KMG]iB)\/s)/g)].pop();
          if (r) { job.received = r[1]; job.speed = r[2]; }
        });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (code, signal) => {
          clearTimeout(timer);
          if (code === 0) { job.cloneSeconds = (Date.now() - job.started) / 1000; return resolve(); }
          const last = tail.split(/[\r\n]+/).filter(Boolean).pop();
          reject(new Error(signal ? `clone stopped after ${CLONE_TIMEOUT_MS / 1000}s` : (last || `git exited with code ${code}`)));
        });
      });
      job.phase = 'scanning';
      job.scanStarted = Date.now();
      let scanNote = '';
      if (ctx.scanRepo) {
        try {
          const info = await ctx.scanRepo(dest, (stage, done, total) => { job.scanStage = stage; job.scanDone = done; job.scanTotal = total; });
          if (info.ok) {
            job.files = info.files_total || 0;
            scanNote = `Scanned into project '${info.project_name}' (${info.files_total} files). `
              + `Next: read_file(path="${scanLabel}") shows its structure.`;
            // The scan linked the files; now validate them in the background,
            // one file at a time (levels L1/L2/L3 stored in the architect).
            // GIT_BUSY_20261124: lib/ is one level deeper than the tool files; '../tools/...' resolved to
            // sandbox_tools/tools/... (missing), so the validation queue never started after a clone
            import('../../tools/master-architect/read_file.js')
              .then((m) => m.runValidationQueue && m.runValidationQueue())
              .catch((e) => console.error(`[validate] could not start: ${e.message}`));
          } else {
            scanNote = `The scan did not finish; read_file(path="${scanLabel}") scans it.`;
          }
        } catch (e) {
          scanNote = `The scan failed (${e.message}); read_file(path="${scanLabel}") scans it.`;
        }
      }
      job.result = `Cloned into ${label}.\n${scanNote}`.trim();
      job.finished = Date.now(); job.phase = 'done';
    } catch (e) {
      job.error = e.message;
      job.phase = 'failed';
    } finally {
      clearInterval(keepAlive);
      try { rememberJob(job, sandboxDir); } catch (err) { console.error(`[git] clone history: ${err.message}`); }
      try { ctx.touch?.(); } catch {}
    }
  })();
  jobs.set(sandboxDir, job);
  return job;
}

// Turn git's cryptic failures into a plain explanation the AI can pass on.
function explainCloneError(raw) {
  const msg = String(raw || '');
  if (/could not read Username|Authentication failed|Repository not found|terminal prompts disabled/i.test(msg)) {
    return 'Repository not found, or it is private. Check the URL; only public repositories can be cloned here.';
  }
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Failed to connect/i.test(msg)) {
    return 'Could not reach the git server. Check the URL, or try again in a moment.';
  }
  if (/clone stopped after/i.test(msg)) {
    return `${msg}. The repository is probably too large for the sandbox; try a smaller one.`;
  }
  if (/already exists and is not an empty directory/i.test(msg)) {
    return 'That folder already exists and is not empty. Pass a different dir.';
  }
  if (/No space left|Disk quota exceeded/i.test(msg)) {
    return 'The repository does not fit in the sandbox (100 GB limit). Try a smaller one.';
  }
  return msg;
}

function jobReport(job, sandboxDir) {
  const since = (t) => Math.round((Date.now() - t) / 1000);
  let text;
  let isError = false;
  if (job.phase === 'done') text = job.result;
  else if (job.phase === 'failed') { text = `Clone failed: ${explainCloneError(job.error)}`; isError = true; }
  else if (job.phase === 'cloning') {
    // GIT_BUSY_20261124: no progress action for the AI; git rejects commands until the job is done
    text = `Cloning into ${job.label}: ${job.step}${job.pct !== null ? ` ${job.pct}%` : ''}${job.speed ? ` at ${job.speed}` : ''} (${since(job.started)}s so far). `
      + 'It runs in the background and the user sees its live progress card. Do other work meanwhile; git rejects commands until it is done.';
  } else {
    text = `Clone finished; now mapping the repository${job.scanTotal ? ` (${job.scanDone}/${job.scanTotal} files)` : ''} (${since(job.scanStarted)}s so far). `
      + 'It runs in the background and the user sees its live progress card. Do other work meanwhile; git rejects commands until it is done.';
  }
  // structuredContent: read by the git view (ui://itamos-sandbox/clone-progress.html), view "clone"
  // GIT_SPEED_20261121: received/speed + phase durations for the two bars (clone on top, mapping below)
  const end = job.finished || Date.now();
  const structuredContent = {
    view: 'clone', jobId: job.id,
    repo: job.repo, phase: job.phase, step: job.step, pct: job.pct,
    received: job.received || null, speed: job.speed || null,
    cloneSeconds: job.cloneSeconds != null ? Math.round(job.cloneSeconds * 10) / 10 : null,
    scanSeconds: job.scanStarted ? Math.round((end - job.scanStarted) / 100) / 10 : null,
    scanStage: job.scanStage, scanDone: job.scanDone, scanTotal: job.scanTotal, files: job.files,
    seconds: since(job.started),
    ...(job.phase === 'failed' ? { error: hidePaths(explainCloneError(job.error), sandboxDir) } : {}),
  };
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: hidePaths(text, sandboxDir) }], structuredContent };
}


export default {
  name: 'git',
  // PROGRESS_WIDGET_20261120: MCP Apps hosts render this view for git calls (one progress bar)
  // WIDGET_DBG_20261120: flat legacy key too, for hosts on the older draft
  _meta: { ui: { resourceUri: 'ui://itamos-sandbox/clone-progress.html' }, 'ui/resourceUri': 'ui://itamos-sandbox/clone-progress.html' },
  description: 'Git operations inside your sandbox. Use clone to pull a repo: when it finishes, the folder is scanned into a project and read_file(path="<project>") shows its file nodes. '
    + 'Small repos return the finished result directly; for bigger ones clone replies at once and keeps working in the background, so check it with action "job" every few seconds (never start the clone again). '
    + 'Use status to see changes and commit to save your work. clone defaults to the sandbox root when dir is omitted; pass the same dir to status/commit afterwards.',
  schema: {
    action:  z.enum(['clone', 'job', 'status', 'commit', 'push']).describe('Git action. job = progress of the running clone; push = send commits to the private share the repo came from'),
    url:     z.string().optional().describe('Repository URL (for clone) — must be a remote git/http(s)/ssh URL, not a local path'),
    message: z.string().optional().describe('Commit message (for commit)'),
    dir:     z.string().optional().describe('Target directory for clone (relative to the sandbox, default: sandbox root), and for status/commit when the repo is not in the sandbox root'),
  },
  async handler(args, ctx) {
    const { sandboxDir } = ctx;
    const fail = (text) => ({ isError: true, content: [{ type: 'text', text: hidePaths(text, sandboxDir) }] });
    try {
      const path = await import('path');
      const fsp  = await import('fs/promises');

      // Resolve dir against sandboxDir and refuse anything that escapes it
      // (absolute path, ../ traversal, or a symlink pointing outside).
      async function resolveInSandbox(rawDir) {
        const joined   = path.resolve(sandboxDir, rawDir || '.');
        const rootReal = await fsp.realpath(sandboxDir);
        const real     = await fsp.realpath(joined).catch(() => joined); // ok if it doesn't exist yet (clone dest)
        if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null;
        return joined;
      }

      if (args.action === 'job' && args.jobId) {     // GIT_JOBID_20261124: this card's own clone
        const live = jobs.get(sandboxDir);
        if (live && live.id === args.jobId) return jobReport(live, sandboxDir);
        const h = history.get(args.jobId);
        if (h) return { ...(h.isError ? { isError: true } : {}), content: [{ type: 'text', text: h.text }], structuredContent: h.structuredContent };
        return { content: [{ type: 'text', text: 'Unknown clone.' }], structuredContent: { view: 'clone', jobId: args.jobId, phase: 'unknown' } };
      }
      if (args.action === 'job') {
        const job = jobs.get(sandboxDir);
        // GIT_POLLSTOP_20261124: a final state, so a card still polling (e.g. after a restart) stops
        if (!job) return { content: [{ type: 'text', text: 'No clone is running in this sandbox.' }],
                           structuredContent: { view: 'clone', phase: 'failed', error: 'No clone is running here any more (the sandbox was restarted, or the clone ended earlier).' } };
        return jobReport(job, sandboxDir);
      }

      if (args.action === 'clone') {
        const running = jobs.get(sandboxDir);
        if (running && (running.phase === 'cloning' || running.phase === 'scanning')) {
          return jobReport(running, sandboxDir);
        }
        if (!args.url) return fail('url is required for clone');

        // Only allow fetching from a remote git service, never a path on this host.
        const url = args.url.trim();
        const isRemote = /^(https?|git|ssh):\/\//i.test(url) || /^[\w.-]+@[\w.-]+:/.test(url); // scp-like git@host:path
        if (!isRemote) return fail('clone url must be a remote git/http(s)/ssh URL, not a local path');

        // No dir given -> clone straight into the slot root (matches the default status/commit target).
        const dest = await resolveInSandbox(args.dir || '.');
        if (!dest) return fail('dir must stay inside the sandbox');
        if (!args.dir) {
          const existing = await fsp.readdir(dest).catch(() => []);
          if (existing.length) return fail('sandbox root is not empty — pass dir to clone into a subfolder');
        }

        const label = args.dir || '. (sandbox root)';
        const job = startCloneJob(sandboxDir, url, dest, label, args.dir || '.', ctx);
        await Promise.race([job.done, sleep(QUICK_WAIT_MS)]);
        if (job.phase === 'done' || job.phase === 'failed') return jobReport(job, sandboxDir);
        const report = jobReport(job, sandboxDir);
        return { content: [{ type: 'text', text: `Clone started and running in the background. ${report.content[0].text}` }], structuredContent: report.structuredContent };
      }

      if (args.action === 'status') {
        const cwd = await resolveInSandbox(args.dir);
        if (!cwd) return fail('dir must stay inside the sandbox');
        const { stdout } = await execFileAsync('git', ['-C', cwd, 'status', '--short'], { timeout: 10000 });
        return { content: [{ type: 'text', text: stdout || 'No changes' }] };
      }

      if (args.action === 'commit') {
        if (!args.message) return fail('message is required for commit');
        const cwd = await resolveInSandbox(args.dir);
        if (!cwd) return fail('dir must stay inside the sandbox');
        await execFileAsync('git', ['-C', cwd, '-c', 'user.email=sandbox@itamos.local', '-c', 'user.name=sandbox',
                                     'add', '-A'], { timeout: 10000 });
        const { stdout } = await execFileAsync('git', ['-C', cwd, '-c', 'user.email=sandbox@itamos.local', '-c', 'user.name=sandbox',
                                                        'commit', '-m', args.message], { timeout: 10000 });
        return { content: [{ type: 'text', text: stdout }] };
      }

      // GIT_PUSH_20261124: push the current branch back to origin, and only when origin is the owner's
      // private loopback share (the server gate already limits push to the owner's token).
      if (args.action === 'push') {
        const cwd = await resolveInSandbox(args.dir);
        if (!cwd) return fail('dir must stay inside the sandbox');
        const { stdout: o } = await execFileAsync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { timeout: 10000 });
        const origin = o.trim();
        if (!origin || !(await isPrivateGitUrl(origin))) return fail('push only goes to the private share this repo was cloned from');
        const { stdout: b } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 10000 });
        const branch = b.trim();
        const r = await execFileAsync('git', ['-C', cwd, 'push', '--porcelain', 'origin', `HEAD:refs/heads/${branch}`], { timeout: 120000 });
        const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
        return { content: [{ type: 'text', text: out || 'Pushed.' }],
                 structuredContent: { view: 'push', branch, upToDate: /\[up to date\]/.test(out) } };
      }
      return fail(`unknown action: ${args.action}`);
    } catch (e) {
      return fail(`Error: ${e.message}`);
    }
  },
};
