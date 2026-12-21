import { z } from 'zod';
import engine from './lib/git_engine.js';

// GIT_VIEW_20261121: the visible git tool. The real work is done by lib/git_engine.js
// (not registered as a tool: the loader only loads top-level files). Every call of this
// tool gets the git view (ui://itamos-sandbox/clone-progress.html):
//   clone    -> two bars: clone (step, size, speed) on top, mapping (files) below
//   status   -> list of changed files
//   commit   -> commit hash, branch, message and files with +/- lines
// GIT_BUSY_20261124: while a clone or its mapping runs, every git command is rejected with the clone's state
// (the card shows live progress instead of an empty frame); there is no progress action for the AI any more.
// The view polls the app-only tool git_progress (sandbox_tools/git_progress.js).
// GIT_CARDV2_20261124: versioned view URI - hosts cache a view per URI, so changed card code needs a new one
const VIEW_URI = 'ui://itamos-sandbox/clone-progress-v5.html';   // v5: GIT_JOBID_20261124

async function resolveInSandbox(sandboxDir, rawDir) {
  const path = await import('path');
  const fsp = await import('fs/promises');
  const joined = path.resolve(sandboxDir, rawDir || '.');
  const rootReal = await fsp.realpath(sandboxDir);
  const real = await fsp.realpath(joined).catch(() => joined);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null;
  return joined;
}

function parseStatus(text) {
  return String(text || '').split('\n').filter((l) => l.trim() && l !== 'No changes')
    .map((l) => ({ code: l.slice(0, 2).trim() || '?', path: l.slice(3) }));
}

async function commitInfo(ctx, cwd) {
  const run = (a) => ctx.execFileAsync('git', ['-C', cwd, ...a], { timeout: 10000 }).then((r) => r.stdout);
  const [head, numstat, branch] = await Promise.all([
    run(['log', '-1', '--format=%h%x09%s']),
    run(['show', '--numstat', '--format=', 'HEAD']),
    run(['branch', '--show-current']).catch(() => ''),
  ]);
  const [hash, ...subj] = head.trim().split('\t');
  const files = numstat.split('\n').filter(Boolean).map((l) => {
    const [add, del, ...p] = l.split('\t');
    return { path: p.join('\t'), add: add === '-' ? null : Number(add), del: del === '-' ? null : Number(del) };
  });
  return { hash, subject: subj.join('\t'), branch: branch.trim(), files,
           added: files.reduce((s, f) => s + (f.add || 0), 0), deleted: files.reduce((s, f) => s + (f.del || 0), 0) };
}

const textOf = (r) => (r && Array.isArray(r.content) && r.content[0] && r.content[0].text) || '';

export default {
  name: 'git',
  _meta: { ui: { resourceUri: VIEW_URI }, 'ui/resourceUri': VIEW_URI },
  description: 'Git inside your sandbox. clone pulls a repo and maps it into a project in the background; the user sees its live progress card. '
    + 'While a clone or its mapping runs, this tool rejects every command (busy): do other work meanwhile and do not poll; '
    + 'it accepts commands again when the clone is done, and read_file(path="<project>") shows the project once it is mapped. '
    + 'status lists changed files; commit saves your work; push sends your commits back to the private share the repo came from (owner only). '
    + 'clone defaults to the sandbox root when dir is omitted; pass the same dir to status/commit/push afterwards.',
  schema: {
    // GIT_CARDV2_20261124: a string, so the legacy "progress" poll of cards loaded before 2026-11-24 still validates
    action:  z.string().describe('clone = pull and map a repo (runs in the background); status = changed files; commit = save your work; push = send commits to the private share (owner only)'),
    url:     z.string().optional().describe('Repository URL (for clone) — must be a remote git/http(s)/ssh URL, not a local path'),
    message: z.string().optional().describe('Commit message (for commit)'),
    dir:     z.string().optional().describe('Target directory for clone (relative to the sandbox, default: sandbox root), and for status/commit when the repo is not in the sandbox root'),
  },
  async handler(args, ctx) {
    const action = args.action;
    // GIT_CARDV2_20261124: legacy poll of an older cached card (its bar would stand still otherwise)
    if (action === 'progress') return engine.handler({ action: 'job' }, ctx);
    if (!['clone', 'status', 'commit', 'push'].includes(action)) {
      return { isError: true, content: [{ type: 'text', text: `unknown action: ${action} (clone, status, commit or push)` }] };
    }
    // busy: a clone or its mapping is running -> reject, with its state for the card
    const cur = await engine.handler({ action: 'job' }, ctx);
    const st = cur && cur.structuredContent;
    if (st && (st.phase === 'cloning' || st.phase === 'scanning')) {
      return { isError: true, structuredContent: st,
               content: [{ type: 'text', text: `Busy: git accepts no commands until the running clone is done. ${textOf(cur)}` }] };
    }
    if (action === 'clone') return engine.handler(args, ctx);
    if (action === 'push') {   // GIT_PUSH_20261124
      const r = await engine.handler(args, ctx);
      if (r.isError) return { ...r, structuredContent: { view: 'error', action, error: textOf(r) } };
      return { ...r, structuredContent: { ...(r.structuredContent || { view: 'push' }), dir: args.dir || '.' } };
    }

    if (action === 'status' || action === 'commit') {
      const r = await engine.handler(args, ctx);
      if (r.isError) return { ...r, structuredContent: { view: 'error', action, error: textOf(r) } };
      const cwd = await resolveInSandbox(ctx.sandboxDir, args.dir);
      if (action === 'status') {
        return { ...r, structuredContent: { view: 'status', dir: args.dir || '.', files: parseStatus(textOf(r)) } };
      }
      try {
        const info = await commitInfo(ctx, cwd);
        return { ...r, structuredContent: { view: 'commit', dir: args.dir || '.', ...info } };
      } catch (e) {
        return { ...r, structuredContent: { view: 'commit', dir: args.dir || '.', subject: args.message, files: [] } };
      }
    }
    return { isError: true, content: [{ type: 'text', text: `unknown action: ${action}` }] };
  },
};
