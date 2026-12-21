// Offline test of GIT_BUSY_20261124 (no server restart): the git tool's handler with a temporary sandbox dir.
// 1. clone a small public repo with a slow mapping step (stub scanRepo: 6 s) -> returns while running
// 2. status during the mapping -> must be rejected (isError, "Busy", structuredContent.view = clone)
// 3. git_progress -> running state
// 4. after the job -> status accepted, git_progress reports done
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import git from '../sandbox_tools/git.js';
import gitProgress from '../sandbox_tools/git_progress.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitbusy-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = {
  sandboxDir: dir,
  execFileAsync: promisify(execFile),
  touch() {},
  async scanRepo(dest, cb) {                       // slow stub of the architect scan
    for (let i = 1; i <= 6; i++) { cb('scan', i, 6); await sleep(1000); }
    return { ok: true, project_name: 'demo', files_total: 6 };
  },
};
const brief = (r) => `${r.isError ? 'REJECTED' : 'ok'} | ${String(r.content?.[0]?.text || '').slice(0, 150)} | view=${r.structuredContent?.view} phase=${r.structuredContent?.phase}`;

const t0 = Date.now();
const c = await git.handler({ action: 'clone', url: 'https://github.com/octocat/Hello-World.git', dir: 'hw' }, ctx);
console.log(`clone   (${Date.now() - t0} ms):`, brief(c));
const s1 = await git.handler({ action: 'status', dir: 'hw' }, ctx);
console.log('status while running:', brief(s1));
const c2 = await git.handler({ action: 'clone', url: 'https://github.com/octocat/Spoon-Knife.git', dir: 'sk' }, ctx);
console.log('second clone while running:', brief(c2));
console.log('git_progress:', brief(await gitProgress.handler({}, ctx)));
for (let i = 0; i < 30; i++) {
  const p = await gitProgress.handler({}, ctx);
  if (p.structuredContent?.phase === 'done' || p.structuredContent?.phase === 'failed') break;
  await sleep(1000);
}
console.log('git_progress after:', brief(await gitProgress.handler({}, ctx)));
console.log('status after:', brief(await git.handler({ action: 'status', dir: 'hw' }, ctx)));
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
