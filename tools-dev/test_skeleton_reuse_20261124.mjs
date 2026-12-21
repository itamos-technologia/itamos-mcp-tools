// Sandbox web_skeleton: an explicit skeleton call renders fresh (SKELETON_FRESH), but an unchanged page must not be
// embedded again (SKELETON_REUSE). Counts requests reaching a stand-in embedder (SKEL_EMBEDDER_URL override if the
// module reads one, else wraps global fetch for calls to the configured embedder URL).
import fs from 'node:fs';
import http from 'node:http';
const dir = '/fast/build/spm-tmp/skel_reuse_test'; fs.mkdirSync(dir, { recursive: true });
const page = (w) => fs.writeFileSync(`${dir}/index.html`, `<!doctype html><html><head><title>t</title></head><body><main><h1>${w}</h1><p>${w} paragraph with enough words to be a real section of text for the page.</p></main></body></html>`);
page('ALPHA');
const srv = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(fs.readFileSync(`${dir}/index.html`)); }).listen(18978);
let embedCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => { if (/embed/i.test(String(u))) embedCalls++; return realFetch(u, o); };
const http0 = http.request;
http.request = function (opts, ...rest) {
  const p = typeof opts === 'string' ? opts : `${opts.host || opts.hostname}:${opts.port}${opts.path || ''}`;
  if (/:8091|embed/i.test(p)) embedCalls++;
  return http0.call(this, opts, ...rest);
};
const tool = (await import('../tools/web-skeleton/web_skeleton.js')).default;
const call = async (a) => { const r = await tool.handler(a, {}); return r?.content?.[0]?.text ?? ''; };
const url = 'http://127.0.0.1:18978/';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
const a = await call({ action: 'skeleton', url }); const n1 = embedCalls;
const b = await call({ action: 'skeleton', url }); const n2 = embedCalls;
page('BRAVO');
const c = await call({ action: 'skeleton', url }); const n3 = embedCalls;
console.log(`embedder requests: first ${n1}, unchanged again +${n2 - n1}, changed +${n3 - n2}`);
ok(a.includes('ALPHA') && b.includes('ALPHA'), 'unchanged page renders the same');
ok(n2 === n1, 'unchanged page is not embedded again');
ok(c.includes('BRAVO') && !c.includes('ALPHA'), 'changed page shows the new content');
ok(n1 === 0 || n3 > n2, 'changed page is embedded again (when the embedder is in use)');
srv.close(); fs.rmSync(dir, { recursive: true, force: true });
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
