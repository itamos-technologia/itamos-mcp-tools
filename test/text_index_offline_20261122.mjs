// Offline test of the text index (titles + combined search) with the PATCHED tools, in a throwaway slot under the
// same AsyncLocalStorage context the sandbox server uses. Does not touch the running server or real slots.
// Run with the sandbox env + ITAMOS_POINTERS=embed (see run_text_index_offline_20261122.sh).
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
globalThis.__sandboxCtx = new AsyncLocalStorage();

const SLOT = '/tmp/textindex_test_slot_20261122';
fs.rmSync(SLOT, { recursive: true, force: true });
fs.mkdirSync(path.join(SLOT, 'notes'), { recursive: true });
const runCtx = { slotDir: SLOT, architectDb: path.join(SLOT, '.architect.db'), stateDir: path.join(SLOT, '.read_file_state') };
const ctx = { sandboxDir: SLOT, jailPath: (p) => path.resolve(SLOT, p), touch: () => {} };
const run = (fn) => globalThis.__sandboxCtx.run(runCtx, fn);
const text = (r) => r?.content?.[0]?.text ?? JSON.stringify(r);

const rf = (await import('../sandbox_tools/read_file.js')).default;
const wf = (await import('../sandbox_tools/write_file.js')).default;

const notes = fs.readFileSync('/fast/sandboxes/slot_001/notes/embed_test.txt', 'utf8');
const md = fs.readFileSync('/tank/projects/llamacpp-gfx900/docs/build.md', 'utf8').slice(0, 20000);

await run(() => wf.handler({ path: path.join(SLOT, 'notes/embed_test.txt'), content: notes, project: 'ti-test' }, ctx));
await run(() => wf.handler({ path: path.join(SLOT, 'notes/build.md'), content: md, project: 'ti-test' }, ctx));

console.log('== project');
console.log(text(await run(() => rf.handler({ path: 'ti-test' }, ctx))).slice(0, 600));

for (const coord of ['a', 'b']) {
  const t0 = Date.now();
  const r = JSON.parse(text(await run(() => rf.handler({ path: 'ti-test', segment: coord }, ctx))));
  console.log(`\n== read ${coord} (${r.file}) ${Date.now() - t0} ms`);
  for (const s of (r.segments || []).slice(0, 14)) console.log('  ' + s);
}
// second read: cached, should be fast
{ const t0 = Date.now(); await run(() => rf.handler({ path: 'ti-test', segment: 'b' }, ctx)); console.log(`\n== read b again ${Date.now() - t0} ms (cached)`); }

for (const q of ['router', 'baking', 'how is work spread over the two GPUs', 'compile with AMD GPU support', 'bread recipe']) {
  const t0 = Date.now();
  const r = JSON.parse(text(await run(() => rf.handler({ path: 'ti-test', search: q }, ctx))));
  console.log(`\n== search "${q}" (${Date.now() - t0} ms) files_with_hits ${r.files_with_hits} meaning_hits ${r.meaning_hits || 0}`);
  for (const f of r.results || []) { console.log('  ' + f.file); for (const h of f.hits) console.log('     ' + String(h).slice(0, 150)); }
}

const Database = (await import('../tools/master-architect/node_modules/better-sqlite3/lib/index.js')).default;
const d = new Database(runCtx.architectDb, { readonly: true });
console.log('\n== DB rows:', ['text_embeddings', 'text_files', 'text_segments'].map((t) => `${t} ${d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n}`).join(', '));
process.exit(0);
