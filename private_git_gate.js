// ═══════════════════════════════════════════════════════════════════════════
// PRIVATE_GIT_20261122: gate for the Monster git share (loopback git daemon, itamos-git-share.service).
//
// The sandbox's git tool runs `git clone` on the host itself, so a clone URL that points at loopback or a private
// network would reach services that are only meant for the owner (the private repo share). This gate sits in the MCP
// layer (server-sandbox.js tool callback), before any tool runs:
//   - git clone to a public host                -> passes, unchanged
//   - git clone to loopback / private / link-local / CGNAT (Tailscale) / unparseable / unresolvable host
//       caller's sandbox key on the allowlist    -> passes
//       anyone else                              -> the git tool's own "not found" answer (the share stays hidden)
// Hostnames are resolved (all A/AAAA records), so a public name pointing at 127.0.0.1 is treated as private.
// Allowlist: one sha256 hex of a sandbox key per line (the key itself is never stored), file mode 600,
// default data/private_git_allow.txt, override ITAMOS_PRIVATE_GIT_ALLOW. Re-read on every check (no restart needed).
// Self-contained: remove the import + one call in server-sandbox.js and the server behaves as before.
// ═══════════════════════════════════════════════════════════════════════════
import fs from 'fs';
import crypto from 'crypto';
import dns from 'dns';
import net from 'net';

export const HIDDEN_MESSAGE = 'Repository not found, or it is private. Check the URL; only public repositories can be cloned here.';

export function urlHost(url) {
  const s = String(url || '').trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(s) || /^[\w.-]+@(\[[^\]]+\]|[\w.-]+):/.exec(s);
  return m ? m[1].replace(/^\[|\]$/g, '').toLowerCase() : '';
}

function ipv4Private(a) {
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  return p[0] === 0 || p[0] === 10 || p[0] === 127
      || (p[0] === 100 && p[1] >= 64 && p[1] <= 127)        // CGNAT, Tailscale 100.64/10
      || (p[0] === 169 && p[1] === 254)
      || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
      || (p[0] === 192 && p[1] === 168)
      || p[0] >= 224;                                        // multicast / reserved
}

export function ipPrivate(addr) {
  const a = String(addr).toLowerCase();
  if (net.isIPv4(a)) return ipv4Private(a);
  if (net.isIPv6(a)) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return ipv4Private(mapped[1]);
    return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);   // ULA fc00::/7, link-local fe80::/10
  }
  return true;   // not an IP literal here = caller's bug: fail closed
}

// true = the URL would reach a private / local address (or can't be checked).
export async function isPrivateGitUrl(url) {
  const host = urlHost(url);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (net.isIP(host)) return ipPrivate(host);
  if (/^[0-9x.]+$/.test(host)) return true;                // decimal / hex / octal IP forms
  try {
    const addrs = await dns.promises.lookup(host, { all: true, verbatim: true });
    return !addrs.length || addrs.some((r) => ipPrivate(r.address));
  } catch {
    return true;                                           // unresolvable: hide, git would fail anyway
  }
}

export function keyHash(sandboxKey) {
  return crypto.createHash('sha256').update(String(sandboxKey)).digest('hex');
}

export function allowListPath(dataDir) {
  return process.env.ITAMOS_PRIVATE_GIT_ALLOW || `${dataDir}/private_git_allow.txt`;
}

export function isAllowed(who, dataDir) {
  if (!String(who).startsWith('key:')) return false;       // IP identities (local tests) never get the share
  let text;
  try { text = fs.readFileSync(allowListPath(dataDir), 'utf8'); } catch { return false; }
  const h = keyHash(String(who).slice(4));
  return text.split('\n').some((l) => {
    const t = l.trim();
    return t.length === h.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(h));
  });
}

// null = let the call through; otherwise the tool result to return instead.
export async function gateToolCall(toolName, args, who, dataDir) {
  // GIT_PUSH_20261124: push exists only for the owner (allow-listed token); everyone else gets an unknown action
  if (toolName === 'git' && args?.action === 'push') {
    if (isAllowed(who, dataDir)) return null;
    return { isError: true, content: [{ type: 'text', text: 'unknown action: push (clone, status or commit)' }] };
  }
  if (toolName !== 'git' || args?.action !== 'clone' || !args?.url) return null;
  if (!(await isPrivateGitUrl(args.url))) return null;
  if (isAllowed(who, dataDir)) return null;
  console.log(`[PrivateGit] hidden clone of a private address for ${String(who).startsWith('key:') ? `key:${String(who).slice(4, 12)}…` : who}`);
  return { isError: true, content: [{ type: 'text', text: HIDDEN_MESSAGE }] };
}
