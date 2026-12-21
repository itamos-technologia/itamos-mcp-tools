// test_private_git_gate.mjs — unit test of private_git_gate.js (no server, no network except DNS lookups).
// Run: node tests/test_private_git_gate.mjs   exit 0 = all pass
import fs from 'fs';
import os from 'os';
import path from 'path';
import { gateToolCall, isPrivateGitUrl, keyHash, urlHost, HIDDEN_MESSAGE } from '../private_git_gate.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgg-'));
const OURS = 'sbk_test_owner_key_0123456789';
fs.writeFileSync(path.join(dir, 'private_git_allow.txt'), `# owner\n${keyHash(OURS)}\n`, { mode: 0o600 });
delete process.env.ITAMOS_PRIVATE_GIT_ALLOW;

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails++; };

const privateUrls = [
  'git://127.0.0.1:9418/x/tensile-src', 'git://127.1/x', 'http://localhost/x.git', 'ssh://git@[::1]/x',
  'git://[::ffff:127.0.0.1]/x', 'git://10.1.2.3/x', 'https://172.20.0.5/x', 'git://192.168.50.1/x',
  'git://169.254.1.1/x', 'git://100.64.0.1/x', 'git://0.0.0.0/x', 'git://2130706433/x', 'git://0x7f000001/x',
  'git@192.168.50.1:repo.git', 'git://localhost.localhost/x', 'git://monster.local/x', 'notaurl',
  'git://no-such-host.invalid/x',
];
const publicUrls = ['https://github.com/ggml-org/llama.cpp', 'git@github.com:ggml-org/llama.cpp.git', 'https://gitlab.com/x/y.git'];

for (const u of privateUrls) ok(await isPrivateGitUrl(u), `private: ${u} (host "${urlHost(u)}")`);
for (const u of publicUrls) ok(!(await isPrivateGitUrl(u)), `public:  ${u}`);

const clone = (url) => ({ action: 'clone', url });
const r1 = await gateToolCall('git', clone('git://127.0.0.1:9418/x/tensile-src'), 'key:sbk_someone_else', dir);
ok(r1 && r1.isError && r1.content[0].text === HIDDEN_MESSAGE, 'other key -> hidden (same text as a missing repo)');
ok((await gateToolCall('git', clone('git://127.0.0.1:9418/x/tensile-src'), `key:${OURS}`, dir)) === null, 'our key -> allowed');
ok((await gateToolCall('git', clone('git://127.0.0.1:9418/x'), 'ip:127.0.0.1', dir)) !== null, 'ip identity -> hidden');
ok((await gateToolCall('git', clone('https://github.com/ggml-org/llama.cpp'), 'key:sbk_someone_else', dir)) === null, 'public clone, other key -> allowed');
ok((await gateToolCall('git', { action: 'status' }, 'key:sbk_someone_else', dir)) === null, 'git status -> not gated');
ok((await gateToolCall('read_file', clone('git://127.0.0.1/x'), 'key:sbk_someone_else', dir)) === null, 'other tools -> not gated');
const r2 = await gateToolCall('git', clone('git://127.0.0.1/x'), `key:${OURS}`, path.join(dir, 'missing'));
ok(r2 !== null, 'allowlist file missing -> hidden for everyone (fail closed)');

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
