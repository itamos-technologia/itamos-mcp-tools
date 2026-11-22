// Live check of the slot's architect DB after the sandbox tests: web pages stored there (not in .web_cache),
// text index tables filled. Read-only.
import Database from 'better-sqlite3';
import fs from 'node:fs';
const SLOT = '/fast/sandboxes/slot_001';
const d = new Database(SLOT + '/.architect.db', { readonly: true, fileMustExist: true });
const tables = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('web_pages','text_embeddings','text_files','text_segments')").all().map((r) => r.name);
console.log('tables:', tables.join(', '));
if (tables.includes('web_pages')) {
  for (const r of d.prepare('SELECT url, timestamp, length(data) AS bytes, data FROM web_pages').all()) {
    const j = JSON.parse(r.data);
    console.log(`web_pages: ${r.url}  ${r.bytes} bytes  vectors: ${j.vectors ? Object.keys(j.vectors.ids || {}).length + ' segments, dims ' + j.vectors.dims : 'none'}`);
  }
}
for (const t of ['text_embeddings', 'text_files', 'text_segments']) if (tables.includes(t)) console.log(`${t}: ${d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n} rows`);
console.log('.web_cache present:', fs.existsSync(SLOT + '/.web_cache'));
