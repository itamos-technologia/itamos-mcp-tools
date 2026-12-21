// allow_sandbox_key.mjs <key prefix, e.g. sbk_YVJs> — add the owner's sandbox key to the private git allowlist.
// Finds the full key behind the prefix in data/oauth.json (as logged: "[Pool] Assigned slot_001 → key:sbk_YVJs…"),
// writes only its sha256 to data/private_git_allow.txt (mode 600). The key itself is never printed or stored.
// Refuses when the prefix is ambiguous (more than one key) or unknown.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { keyHash } from '../../private_git_gate.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = process.env.SANDBOX_DATA_DIR || path.join(root, 'data');
const prefix = process.argv[2] || '';
if (!/^sbk_[\w-]{4,}$/.test(prefix)) { console.error('usage: allow_sandbox_key.mjs sbk_XXXX (at least 4 chars after sbk_)'); process.exit(2); }
const store = JSON.parse(fs.readFileSync(path.join(dataDir, 'oauth.json'), 'utf8'));
const keys = new Set(Object.values(store.tokens || {}).map((t) => t.sandboxKey).filter((k) => k && k.startsWith(prefix)));
if (keys.size !== 1) { console.error(`prefix ${prefix}: ${keys.size} matching keys — need exactly 1`); process.exit(1); }
const h = keyHash([...keys][0]);
const file = process.env.ITAMOS_PRIVATE_GIT_ALLOW || path.join(dataDir, 'private_git_allow.txt');
const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
if (have.split('\n').some((l) => l.trim() === h)) { console.log(`already allowed: ${prefix}… (sha256 ${h.slice(0, 12)}…)`); process.exit(0); }
fs.writeFileSync(file, `${have}${have && !have.endsWith('\n') ? '\n' : ''}# ${prefix}… added ${new Date().toISOString()}\n${h}\n`, { mode: 0o600 });
fs.chmodSync(file, 0o600);
console.log(`allowed: ${prefix}… (sha256 ${h.slice(0, 12)}…) -> ${file}`);
