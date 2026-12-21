// Offline test of GIT_JOBID_20261124 (no server restart). Run 1: clone with a stub scan, read the jobId, wait for
// done. Run 2 (node test ... <jobId>, a fresh process = as after a restart): the final state comes from the history.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import git from '../sandbox_tools/git.js';
import gitProgress from '../sandbox_tools/git_progress.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const brief = (r) => `${r.isError ? 'ERR' : 'ok'} | phase=${r.structuredContent?.phase} jobId=${(r.structuredContent?.jobId || '').slice(0, 8)} files=${r.structuredContent?.files} | ${String(r.content?.[0]?.text || '').slice(0, 70)}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobid-'));
const ctx = { sandboxDir: dir, execFileAsync: promisify(execFile), touch() {},
  async scanRepo(dest, cb) { for (let i = 1; i <= 4; i++) { cb('parse', i, 4); await sleep(700); } return { ok: true, project_name: 'demo', files_total: 4 }; } };

if (process.argv[2]) {                      // run 2: fresh process, only the history knows the clone
  console.log('after restart, own id :', brief(await gitProgress.handler({ jobId: process.argv[2] }, ctx)));
  console.log('after restart, bad id :', brief(await gitProgress.handler({ jobId: 'no-such-id' }, ctx)));
  console.log('after restart, no id  :', brief(await gitProgress.handler({}, ctx)));
} else {
  const c = await git.handler({ action: 'clone', url: 'https://github.com/octocat/Hello-World.git', dir: 'hw' }, ctx);
  console.log('clone                  :', brief(c));
  const id = c.structuredContent?.jobId;
  console.log('progress own id        :', brief(await gitProgress.handler({ jobId: id }, ctx)));
  for (let i = 0; i < 30; i++) {
    const p = await gitProgress.handler({ jobId: id }, ctx);
    if (p.structuredContent?.phase === 'done' || p.structuredContent?.phase === 'failed') break;
    await sleep(500);
  }
  console.log('final own id           :', brief(await gitProgress.handler({ jobId: id }, ctx)));
  console.log('JOBID', id);
}
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
