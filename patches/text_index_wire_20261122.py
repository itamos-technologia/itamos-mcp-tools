#!/usr/bin/env python3
# Wire lib/text_index.js (titles + meaning vectors of text segments in the architect DB) into:
#   1. tools/master-architect/read_file.js   - the title hook indexes plain text / markdown files (lazy, on read)
#   2. sandbox_tools/read_file.js            - project search: word hits + meaning hits in text files
#   3. tools/web-skeleton/web_skeleton.js    - page cache from the slot's .web_cache JSON files into the slot's
#                                              architect DB (web_pages), and the shared meaning-hit rule
# Every replacement must match exactly once. Backups next to each file (.bak-textindex-20261122).
import shutil, sys
R = '/tank/projects/mcp-sandbox-public/'

def patch(rel, pairs):
    p = R + rel
    src = open(p).read()
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            sys.exit(f'{rel}: pattern found {n} times, expected 1:\n{old[:200]}')
        src = src.replace(old, new)
    shutil.copy2(p, p + '.bak-textindex-20261122')
    open(p, 'w').write(src)
    print('patched', rel)

# ── 1. architect read_file: title hook ─────────────────────────────────────────────────────────────────────
patch('tools/master-architect/read_file.js', [
    ('async function aiTitleSegments(segments, content) {',
     '// opts { filePath, lang }: plain text / markdown with ITAMOS_POINTERS=embed go to lib/text_index.js (title +\n'
     '// meaning vectors from one embedder call per segment, cached in the architect DB); everything else as before.\n'
     'async function aiTitleSegments(segments, content, opts = null) {'),
    ('''    return (cut > 0 ? t.slice(0, cut) : t.slice(0, maxName - 2)) + ' …';
  };
  if (POINTERS_EMBED) {''',
     '''    return (cut > 0 ? t.slice(0, cut) : t.slice(0, maxName - 2)) + ' …';
  };
  if (opts && opts.lang) {
    const { TEXT_LANGS, indexTextSegments } = await import('./lib/text_index.js');
    if (TEXT_LANGS.has(opts.lang) && await indexTextSegments(segments, content, { ...opts, shorten })) return;
  }
  if (POINTERS_EMBED) {'''),
    ('const { segments, hasParseErrors } = await workerSegmentFile(filePath, content, lang, aiTitleSegments);',
     'const { segments, hasParseErrors } = await workerSegmentFile(filePath, content, lang,\n'
     '    (segs, text) => aiTitleSegments(segs, text, { filePath: path.resolve(filePath), lang }));'),
    ('const reseg = await workerSegmentFile(buffer.path, finalText, buffer.language, aiTitleSegments);',
     'const reseg = await workerSegmentFile(buffer.path, finalText, buffer.language,\n'
     '        (segs, text) => aiTitleSegments(segs, text, { filePath: path.resolve(buffer.path), lang: buffer.language }));'),
])

# ── 2. sandbox read_file: combined search ──────────────────────────────────────────────────────────────────
patch('sandbox_tools/read_file.js', [
    ("import { reindexFile } from '../tools/master-architect/lib/scan.js';\n",
     "import { reindexFile } from '../tools/master-architect/lib/scan.js';\n"
     "import { segmentFile } from '../tools/master-architect/lib/segmenter.js';\n"
     "import { TEXT_LANGS, textIndexOn, textIndexFresh, indexTextSegments, textMeaningSearch } from '../tools/master-architect/lib/text_index.js';\n"),
    ('''    "SELECT address, rel_path, abs_path FROM files WHERE project_id = ? AND present_on_disk = 1 AND category != 'opaque_binary'"''',
     '''    "SELECT address, rel_path, abs_path, language FROM files WHERE project_id = ? AND present_on_disk = 1 AND category != 'opaque_binary'"'''),
    ('''  return {
    project: project.name,
    search: term,
    ...(nameHits.length ? { file_names: nameHits } : {}),
    files_with_hits: filesWithHits,''',
     '''  // Meaning hits in text files (plain text, markdown): a file not indexed for its current content is indexed
  // now (titles + vectors, lib/text_index.js), then the search words are matched by meaning. A hit that the
  // word search already listed is marked "+ meaning"; the others are added after the word hits of their file.
  let meaningCount = 0;
  if (textIndexOn()) {
    const textFiles = files.filter((f) => TEXT_LANGS.has(f.language));
    const shorten = (t) => {
      if (t.length <= 100) return t;
      const cut = t.lastIndexOf(' ', 98);
      return (cut > 0 ? t.slice(0, cut) : t.slice(0, 98)) + ' …';
    };
    for (const f of textFiles) {
      let content;
      try { content = fs.readFileSync(f.abs_path, 'utf8'); } catch { continue; }
      if (textIndexFresh(f.abs_path, content)) continue;
      try {
        await segmentFile(f.abs_path, content, f.language,
          (segs, text) => indexTextSegments(segs, text, { filePath: f.abs_path, lang: f.language, shorten }));
      } catch (e) { console.error('[read_file] text index:', e.message); }
    }
    let meaning = [];
    try { meaning = await textMeaningSearch(textFiles.map((f) => f.abs_path), term); }
    catch (e) { console.error('[read_file] meaning search skipped:', e.message); }
    meaningCount = meaning.length;
    const byPath = new Map(files.map((f) => [f.abs_path, f]));
    const byKey = new Map(results.map((r) => [r.file, r]));
    for (const m of meaning) {
      const f = byPath.get(m.abs_path);
      if (!f) continue;
      const key = `${f.address} ${path.basename(f.rel_path)}`;
      const coord = `${f.address}.${m.address}`;
      let r = byKey.get(key);
      if (!r) { r = { file: key, hits: [] }; results.push(r); byKey.set(key, r); filesWithHits++; }
      const i = r.hits.findIndex((h) => h.startsWith(`${coord}  `));
      if (i >= 0) r.hits[i] += '  (+ meaning)';
      else r.hits.push(`${coord}  ${m.kind} ${m.title}  (meaning, lines ${m.line_start}-${m.line_end})`);
    }
  }
  return {
    project: project.name,
    search: term,
    ...(nameHits.length ? { file_names: nameHits } : {}),
    files_with_hits: filesWithHits,
    ...(meaningCount ? { meaning_hits: meaningCount } : {}),'''),
])

# ── 3. web_skeleton: page cache in the slot's architect DB, shared meaning rule ─────────────────────────────
patch('tools/web-skeleton/web_skeleton.js', [
    ("import { annotateCode, codeOutline, parseCodeAddress, readCode } from './code_view.js';\n",
     "import { annotateCode, codeOutline, parseCodeAddress, readCode } from './code_view.js';\n"
     "import { getDb } from '../master-architect/lib/db.js';\n"
     "import { pickMeaningMatches } from '../master-architect/lib/text_index.js';\n"),
    ('''if (top < MEANING_MIN) return [];
const smallPage = scored.length < MEANING_SMALL_PAGE;
const topZ = (top - mean) / sd;
return scored
  .map((m) => ({ ...m, z: (m.score - mean) / sd }))
  .filter((m) => m.score >= MEANING_MIN
    && (smallPage || m.z >= MEANING_Z)
    && (m.score >= top - MEANING_SPREAD || (MEANING_ZDROP > 0 && !smallPage && m.z >= topZ - MEANING_ZDROP)))
  .slice(0, MEANING_MAX);''',
     '''// (the selection rule is shared with read_file's text search: lib/text_index.js)
return pickMeaningMatches(scored, MEANING_MAX);'''),
    ('''// In the sandbox each slot keeps its own small page cache ON DISK, inside the
// slot (wiped with it): SLOT_CACHE_PAGES pages, no expiry. Outside the sandbox
// the in-memory cache below is used unchanged.
const SLOT_CACHE_PAGES = 3;''',
     '''// In the sandbox each slot keeps its page cache (skeleton, sections, meaning vectors) in its own architect DB
// (<slot>/.architect.db, table web_pages, wiped with the slot): SLOT_CACHE_PAGES pages, no expiry.
// Outside the sandbox the in-memory cache below is used unchanged.
const SLOT_CACHE_PAGES = parseInt(process.env.WEB_SKELETON_SLOT_PAGES || '50', 10);
const _webDbReady = new WeakSet();
function _webDb() {
  const d = getDb();   // the slot's architect DB (sandbox context)
  if (!_webDbReady.has(d)) {
    d.exec('CREATE TABLE IF NOT EXISTS web_pages (url TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, data TEXT NOT NULL)');
    _webDbReady.add(d);
  }
  return d;
}'''),
    ('''function _slotCacheFile(slot, url) {
  return join(_slotCacheDir(slot), createHash('sha1').update(url).digest('hex') + '.json');
}
// Cached pages of a slot, oldest first: [{ file, url, timestamp }]
function _slotCacheList(slot) {
  const dir = _slotCacheDir(slot);
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of names) {
    try {
      const d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      out.push({ file: join(dir, f), url: d.url, timestamp: d.timestamp || 0 });
    } catch {}
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}''',
     '''// Cached pages of a slot, oldest first: [{ url, timestamp }]
function _slotCacheList(slot) {
  try {
    return _webDb().prepare('SELECT url, timestamp FROM web_pages ORDER BY timestamp ASC').all();
  } catch { return []; }
}'''),
    ('''  if (slot) {
    mkdirSync(_slotCacheDir(slot), { recursive: true });
    const file = _slotCacheFile(slot, url);
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ ...data, url, timestamp: Date.now() }));
    renameSync(tmp, file);
    const pages = _slotCacheList(slot).filter((e) => e.file !== file);
    while (pages.length > SLOT_CACHE_PAGES - 1) {
      const old = pages.shift();
      try { unlinkSync(old.file); } catch {}
      _evicted.set(slot, old.url);
    }
    return;
  }''',
     '''  if (slot) {
    const d = _webDb();
    const ts = Date.now();
    d.prepare('INSERT OR REPLACE INTO web_pages (url, timestamp, data) VALUES (?, ?, ?)')
      .run(url, ts, JSON.stringify({ ...data, url, timestamp: ts }));
    const pages = _slotCacheList(slot).filter((e) => e.url !== url);
    while (pages.length > SLOT_CACHE_PAGES - 1) {
      const old = pages.shift();
      d.prepare('DELETE FROM web_pages WHERE url = ?').run(old.url);
      _evicted.set(slot, old.url);
    }
    return;
  }'''),
    ('''    try { return JSON.parse(readFileSync(_slotCacheFile(slot, url), 'utf8')); } catch { return null; }''',
     '''    try {
      const row = _webDb().prepare('SELECT data FROM web_pages WHERE url = ?').get(url);
      return row ? JSON.parse(row.data) : null;
    } catch { return null; }'''),
    ('''    const cached = _slotCacheList(slot).map((e) => e.url);''',
     '''    const cached = _slotCacheList(slot).map((e) => e.url).slice(-10).reverse();   // the 10 most recent'''),
])
print('done')
