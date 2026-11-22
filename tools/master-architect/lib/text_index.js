// Text index: titles and meaning vectors for the segments of text files (plain text, markdown), stored in the
// architect DB like code is - in the sandbox that is the slot's own .architect.db, wiped with the slot.
//
// One embedder call per segment gives both:
//   - the title: the segment's most central sentence (same rule as web_skeleton's pointers, lib/embed_pointer.js);
//   - the vectors: the segment embedded with its section heading as context, cut in pieces under the model's
//     limit when it is long (same format as web_skeleton: first EMBED_DIMS dims, unit length, int8, base64).
// Embeddings are cached by the hash of the text they were made from, so an edit re-embeds only the paragraphs it
// changed. Indexing is lazy: a file is indexed when it is read or searched, never in the background.
//
// On with ITAMOS_POINTERS=embed and an embedder (ITAMOS_EMBEDDER_URL, default the router :8091).
// pickMeaningMatches() is the one selection rule for meaning hits, shared with web_skeleton.
import { createHash } from 'node:crypto';
import { getDb } from './db.js';
import { POINTERS_EMBED, sentences, shortPointer, imageName } from './embed_pointer.js';

export const TEXT_LANGS = new Set(['plaintext', 'markdown']);
// The segmenter language of a file from the files table ('text' there = plain text), or null if not text.
export function textLangOf(fileLanguage) {
  if (fileLanguage === 'text') return 'plaintext';
  return TEXT_LANGS.has(fileLanguage) ? fileLanguage : null;
}

const EMBEDDER_URL = (process.env.ITAMOS_EMBEDDER_URL ?? 'http://127.0.0.1:8091').replace(/\/$/, '');
const EMBEDDER_MODEL = process.env.ITAMOS_EMBEDDER_MODEL || 'embeddinggemma';
const EMBED_DIMS = parseInt(process.env.ITAMOS_EMBED_DIMS || '768', 10);
const EMBED_QUERY_PREFIX = process.env.ITAMOS_EMBED_QUERY_PREFIX ?? 'task: search result | query: ';
const EMBED_DOC_PLAIN = process.env.ITAMOS_EMBED_DOC_PLAIN === '1';
const EMBED_PIECE_TOKENS = parseInt(process.env.ITAMOS_EMBED_PIECE_TOKENS || '1800', 10);
const EMBED_SURE_CHARS = 600;      // a text this short is always under the piece limit
const EMBED_PARALLEL = 6;          // requests in flight (the router spreads them over the GPUs)
const TITLE_MAX_CHARS = 8000;      // ~2k tokens: a bigger segment has no central sentence worth naming it by
const TITLE_MAX_SENTENCES = 40;
const MIN_WORDS = 1;               // a segment without any word ("---", "***") is not embedded; every other is
// Meaning-hit selection (same environment knobs as web_skeleton).
const MEANING_Z = parseFloat(process.env.WEB_SKELETON_MEANING_Z || '2.5');
const MEANING_SPREAD = parseFloat(process.env.WEB_SKELETON_MEANING_SPREAD || '0.1');
const MEANING_MIN = parseFloat(process.env.WEB_SKELETON_MEANING_MIN || '0');
const MEANING_ZDROP = parseFloat(process.env.WEB_SKELETON_MEANING_ZDROP || '0');
const MEANING_SMALL = 20;
export const MEANING_MAX = 10;
// Text search (read_file) only: a segment at or above ABS also qualifies when it does not stand out from its
// corpus (a document all about one topic), and nothing below MIN counts. Qwen3-Embedding: ~0.55 / ~0.45.
const TEXT_MEANING_ABS = parseFloat(process.env.ITAMOS_TEXT_MEANING_ABS || 'Infinity');
const TEXT_MEANING_MIN = parseFloat(process.env.ITAMOS_TEXT_MEANING_MIN || String(MEANING_MIN));

const words = (s) => (String(s || '').match(/[\p{L}\p{N}_]+/gu) || []).length;
const sha1 = (s) => createHash('sha1').update(s).digest('hex');

export function textIndexOn() {
  return POINTERS_EMBED && !!EMBEDDER_URL;
}

// ── storage ──────────────────────────────────────────────────────────────────────────────────────────────
const _ready = new WeakSet();
function db() {
  const d = getDb();
  if (!_ready.has(d)) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS text_embeddings (
        text_hash TEXT NOT NULL, model TEXT NOT NULL, dims INTEGER NOT NULL,
        title TEXT, vecs TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (text_hash, model, dims)
      );
      CREATE TABLE IF NOT EXISTS text_files (
        abs_path TEXT PRIMARY KEY, file_hash TEXT NOT NULL, model TEXT NOT NULL, dims INTEGER NOT NULL,
        indexed_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS text_segments (
        abs_path TEXT NOT NULL, address TEXT NOT NULL, kind TEXT, title TEXT,
        line_start INTEGER, line_end INTEGER, text_hash TEXT NOT NULL,
        PRIMARY KEY (abs_path, address)
      );
      CREATE INDEX IF NOT EXISTS idx_text_segments_hash ON text_segments(text_hash);
    `);
    _ready.add(d);
  }
  return d;
}

// ── vectors ──────────────────────────────────────────────────────────────────────────────────────────────
export function packVec(vec) {
  const v = vec.slice(0, EMBED_DIMS);
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] / n) * 127)));
  return Buffer.from(q.buffer).toString('base64');
}
export function unpackVec(s) {
  const b = Buffer.from(s, 'base64');
  return new Int8Array(b.buffer, b.byteOffset, b.length);
}
function cosine(q, qn, v) {
  let dot = 0, vn = 0;
  for (let i = 0; i < v.length; i++) { dot += q[i] * v[i]; vn += v[i] * v[i]; }
  return dot / (qn * (Math.sqrt(vn) || 1));
}

async function post(path, body, timeout = 60000) {
  const res = await fetch(EMBEDDER_URL + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`embedder ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  }));
}

// A text as pieces under the model's limit (cut by the model's own tokenizer).
async function pieces(text) {
  if (text.length <= EMBED_SURE_CHARS) return [text];
  const tokens = (await post('/tokenize', { content: text })).tokens || [];
  if (tokens.length <= EMBED_PIECE_TOKENS) return [text];
  const out = [];
  for (let i = 0; i < tokens.length; i += EMBED_PIECE_TOKENS) {
    const d = await post('/detokenize', { tokens: tokens.slice(i, i + EMBED_PIECE_TOKENS) });
    if (d.content) out.push(d.content);
  }
  return out;
}

// One call: the vectors of a segment (with its heading as context) and, for a segment of several sentences,
// its most central sentence as title. Returns { title, vecs } (title null when the segment keeps its own name).
async function embedSegment(text, heading) {
  const doc = (p) => EMBED_DOC_PLAIN ? (heading ? `${heading}\n${p}` : p) : `title: ${heading || 'none'} | text: ${p}`;
  const ps = await pieces(text);
  const sents = text.length <= TITLE_MAX_CHARS
    ? sentences(text.replace(/\[edit\]/gi, ' ').replace(/\[\d+\]/g, '')).slice(0, TITLE_MAX_SENTENCES) : [];
  const withSents = sents.length > 1;
  const d = await post('/v1/embeddings', { model: EMBEDDER_MODEL, input: [...ps.map(doc), ...(withSents ? sents : [])] });
  const all = d.data.map((r) => r.embedding);
  const pv = all.slice(0, ps.length);
  let title = sents.length === 1 ? shortPointer(sents[0]) : null;
  if (withSents) {
    // central sentence: closest to the segment itself (the mean of its pieces)
    const whole = pv[0].map((_, i) => pv.reduce((a, v) => a + v[i], 0) / pv.length);
    let wn = 0; for (const x of whole) wn += x * x; wn = Math.sqrt(wn) || 1;
    let best = 0, bestScore = -2;
    for (let k = 0; k < sents.length; k++) {
      const s = cosine(whole, wn, all[ps.length + k]);
      if (s > bestScore) { bestScore = s; best = k; }
    }
    title = shortPointer(sents[best]);
  }
  return { title, vecs: pv.map(packVec) };
}

// ── indexing (called from read_file's title hook with the final segment list, gaps included) ─────────────
// Sets the names of untitled paragraphs (embedder title, or `image ...` for an image-only paragraph) and stores
// every embeddable segment's vectors plus the file's segment rows (address = position in the list, 1-based).
export async function indexTextSegments(segments, content, { filePath, lang, shorten }) {
  if (!textIndexOn() || !TEXT_LANGS.has(lang)) return false;
  const d = db();
  const getEmb = d.prepare('SELECT title, vecs FROM text_embeddings WHERE text_hash = ? AND model = ? AND dims = ?');
  const putEmb = d.prepare('INSERT OR REPLACE INTO text_embeddings (text_hash, model, dims, title, vecs) VALUES (?, ?, ?, ?, ?)');
  let heading = '';
  const jobs = [];
  segments.forEach((seg, i) => {
    if (seg.kind === 'whitespace' || seg.kind === 'gap') return;
    const text = content.slice(seg.startByte, seg.endByte);
    if (seg.kind === 'heading') heading = text.trim().replace(/^#{1,6}\s+/, '').slice(0, 200);
    if (seg._needsAiTitle) {
      const img = imageName(text);
      if (img) { seg.name = shorten(img); seg.aiTitled = true; delete seg._needsAiTitle; }
    }
    if (words(text) < MIN_WORDS) return;
    const ctx = seg.kind === 'heading' ? '' : heading;
    jobs.push({ seg, i, text, ctx, hash: sha1(`${ctx}\n${text}`) });
  });
  const misses = [];
  for (const j of jobs) {
    const row = getEmb.get(j.hash, EMBEDDER_MODEL, EMBED_DIMS);
    if (row) j.emb = { title: row.title, vecs: row.vecs.split('|') };
    else misses.push(j);
  }
  await pool(misses, EMBED_PARALLEL, async (j) => {
    try {
      j.emb = await embedSegment(j.text, j.ctx);
      putEmb.run(j.hash, EMBEDDER_MODEL, EMBED_DIMS, j.emb.title, j.emb.vecs.join('|'));
    } catch (e) {
      console.error('[text_index] embed failed:', e.message);   // the segment keeps its first-line name
    }
  });
  for (const j of jobs) {
    if (j.seg._needsAiTitle && j.emb?.title && j.emb.title.length > 2) {
      j.seg.name = shorten(j.emb.title);
      j.seg.aiTitled = true;
    }
  }
  for (const seg of segments) delete seg._needsAiTitle;
  // file rows: only when every embeddable segment has vectors (else the next read or search retries)
  if (filePath && jobs.every((j) => j.emb)) {
    const tx = d.transaction(() => {
      d.prepare('DELETE FROM text_segments WHERE abs_path = ?').run(filePath);
      const ins = d.prepare('INSERT INTO text_segments (abs_path, address, kind, title, line_start, line_end, text_hash) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const j of jobs) ins.run(filePath, String(j.i + 1), j.seg.kind, j.seg.name, j.seg.startLine, j.seg.endLine, j.hash);
      d.prepare('INSERT OR REPLACE INTO text_files (abs_path, file_hash, model, dims) VALUES (?, ?, ?, ?)')
        .run(filePath, sha1(content), EMBEDDER_MODEL, EMBED_DIMS);
    });
    tx();
  }
  return true;
}

// Is the stored index of this file current for its content?
export function textIndexFresh(filePath, content) {
  const row = db().prepare('SELECT file_hash, model, dims FROM text_files WHERE abs_path = ?').get(filePath);
  return !!row && row.file_hash === sha1(content) && row.model === EMBEDDER_MODEL && row.dims === EMBED_DIMS;
}

// ── selection rule for meaning hits (shared with web_skeleton) ───────────────────────────────────────────
// scored: [{ ...anything, score }]. A hit stands out from the rest of its corpus (z test, skipped for a small
// corpus), is close to the best one (or, with ZDROP, its z is close to the best z), and is above the floor.
// opts: { min, abs } override the floor and add the absolute-score qualifier (read_file's text search).
export function pickMeaningMatches(scored, max = MEANING_MAX, opts = {}) {
  if (!scored.length) return [];
  const floor = opts.min ?? MEANING_MIN, abs = opts.abs ?? Infinity;
  const mean = scored.reduce((a, m) => a + m.score, 0) / scored.length;
  const sd = Math.sqrt(scored.reduce((a, m) => a + (m.score - mean) ** 2, 0) / scored.length) || 1;
  const sorted = [...scored].sort((a, b) => b.score - a.score);
  const top = sorted[0].score;
  if (top < floor) return [];
  const small = sorted.length < MEANING_SMALL;
  const topZ = (top - mean) / sd;
  return sorted
    .map((m) => ({ ...m, z: (m.score - mean) / sd }))
    .filter((m) => m.score >= floor
      && (small || m.z >= MEANING_Z || m.score >= abs)
      && (m.score >= top - MEANING_SPREAD || (MEANING_ZDROP > 0 && !small && m.z >= topZ - MEANING_ZDROP)))
    .slice(0, max);
}

// Meaning search over indexed text files: [{ abs_path, address, kind, title, line_start, line_end, score, z }].
export async function textMeaningSearch(absPaths, query) {
  if (!textIndexOn() || !absPaths.length) return [];
  const d = db();
  const marks = absPaths.map(() => '?').join(',');
  const rows = d.prepare(`
    SELECT s.abs_path, s.address, s.kind, s.title, s.line_start, s.line_end, e.vecs
    FROM text_segments s JOIN text_embeddings e ON e.text_hash = s.text_hash AND e.model = ? AND e.dims = ?
    WHERE s.abs_path IN (${marks})`).all(EMBEDDER_MODEL, EMBED_DIMS, ...absPaths);
  if (!rows.length) return [];
  const qd = await post('/v1/embeddings', { model: EMBEDDER_MODEL, input: `${EMBED_QUERY_PREFIX}${query.slice(0, 1000)}` }, 15000);
  const q = qd.data[0].embedding.slice(0, EMBED_DIMS);
  let qn = 0; for (const x of q) qn += x * x; qn = Math.sqrt(qn) || 1;
  const seen = new Set();   // the same text in two places is scored once, at its first place
  const scored = [];
  for (const r of rows) {
    if (seen.has(r.vecs)) continue;
    seen.add(r.vecs);
    let best = -1;
    for (const s of r.vecs.split('|')) best = Math.max(best, cosine(q, qn, unpackVec(s)));
    const { vecs, ...rest } = r;
    scored.push({ ...rest, score: best });
  }
  return pickMeaningMatches(scored, MEANING_MAX, { min: TEXT_MEANING_MIN, abs: TEXT_MEANING_ABS });
}
