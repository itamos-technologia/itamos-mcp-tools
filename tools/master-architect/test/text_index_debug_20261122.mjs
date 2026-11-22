// Debug the offline text-index test: what the files table says about each file, what the index holds, and the
// raw meaning scores (top 6 with z) for a few queries. Read-only on the throwaway test slot DB.
import Database from 'better-sqlite3';
const DB = '/tmp/textindex_test_slot_20261122/.architect.db';
const d = new Database(DB, { readonly: true });
console.log('files:', d.prepare('SELECT address, rel_path, language, category FROM files').all());
console.log('text_files:', d.prepare('SELECT abs_path, substr(file_hash,1,8) h FROM text_files').all());
console.log('segments per file:', d.prepare('SELECT abs_path, COUNT(*) n FROM text_segments GROUP BY abs_path').all());
const URL = 'http://127.0.0.1:8091';
const PREFIX = 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ';
const rows = d.prepare(`SELECT s.abs_path, s.address, s.title, e.vecs FROM text_segments s JOIN text_embeddings e ON e.text_hash = s.text_hash`).all();
const unpack = (s) => { const b = Buffer.from(s, 'base64'); return new Int8Array(b.buffer, b.byteOffset, b.length); };
for (const q of ['bread recipe', 'how is work spread over the two GPUs', 'baking', 'compile with AMD GPU support']) {
  const r = await fetch(URL + '/v1/embeddings', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3-embedding', input: PREFIX + q }) });
  const v = (await r.json()).data[0].embedding.slice(0, 1024);
  let qn = 0; for (const x of v) qn += x * x; qn = Math.sqrt(qn);
  const sc = rows.map((row) => {
    let best = -1;
    for (const s of row.vecs.split('|')) { const u = unpack(s); let dot = 0, un = 0; for (let i = 0; i < u.length; i++) { dot += v[i] * u[i]; un += u[i] * u[i]; } best = Math.max(best, dot / (qn * Math.sqrt(un))); }
    return { f: row.abs_path.split('/').pop(), a: row.address, t: row.title, s: best };
  });
  const mean = sc.reduce((a, m) => a + m.s, 0) / sc.length, sd = Math.sqrt(sc.reduce((a, m) => a + (m.s - mean) ** 2, 0) / sc.length);
  sc.sort((a, b) => b.s - a.s);
  console.log(`\n"${q}" n=${sc.length} mean=${mean.toFixed(3)} sd=${sd.toFixed(3)}`);
  for (const m of sc.slice(0, 6)) console.log(`  ${m.s.toFixed(3)} z=${((m.s - mean) / sd).toFixed(2)} ${m.f}.${m.a} ${String(m.t).slice(0, 70)}`);
}
