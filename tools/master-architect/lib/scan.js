/**
 * Project scanner — walks a directory tree, classifies each file, populates the DB.
 *
 * Per-file lifecycle (memory-bounded):
 *   read content → parse → write file row + modules + methods → drop content + analysis
 *
 * Only a tiny "pending resolution" record is kept per file (imports + db decls)
 * for the second pass that resolves cross-file references.
 *
 * Address generation per directory:
 *   - `supported` files get numeric addresses: 1.1, 1.2, 1.3, ...
 *   - `coming_soon` and `opaque_*` files get letter addresses: 1.a, 1.b, ...
 *   - `unrecognized` files get no address and are skipped from the DB entirely
 *
 * Concurrency: per-user lock prevents the same user from running multiple
 * simultaneous scans (which would corrupt addressing). Different users are
 * independent (in production they have separate DBs).
 */

import fs from 'fs';
import { createHash } from 'crypto';
import path from 'path';
import {
  detectLanguage, isIgnoredDir, isIgnoredFile, getParser, isVenvInternal, venvRootFor, sandboxCeiling,
} from './registry.js';
import { getDb, estimateTokens, initialVerificationStatus, PARSER_VERSION } from './db.js';
import { parseTree, parseTreeAsync } from './segmenter.js';
import { parseWithRootNode as jsParseWithRootNode } from './parsers/javascript.js';
import { parseWithRootNode as pyParseWithRootNode } from './parsers/python.js';
import { parseWithRootNode as goParseWithRootNode } from './parsers/go.js';
import { parseWithRootNode as csharpParseWithRootNode } from './parsers/csharp.js';
import { parseWithRootNode as phpParseWithRootNode } from './parsers/php.js';
import { parseWithRootNode as swiftParseWithRootNode } from './parsers/swift.js';
import { parseWithRootNode as shellParseWithRootNode } from './parsers/shell.js';
import { parseWithRootNode as cParseWithRootNode } from './parsers/c.js';
import { parseWithRootNode as cppParseWithRootNode } from './parsers/cpp.js';
import { parseWithRootNode as javaParseWithRootNode } from './parsers/java.js';
import { parseWithRootNode as kotlinParseWithRootNode } from './parsers/kotlin.js';
import { parseWithRootNode as rubyParseWithRootNode } from './parsers/ruby.js';
import { parseWithRootNode as rustParseWithRootNode } from './parsers/rust.js';
// Languages whose module/import/db extraction runs over the worker's shared parse
// tree (one parse, many projections). Each value takes (rootNode, content).
// Exported for lib/scan_worker.js (parallel scan parse, 2026-11-19).
export const SHARED_PARSERS = {
  javascript: (rootNode, content) => jsParseWithRootNode(rootNode, content),
  python: (rootNode) => pyParseWithRootNode(rootNode),
  go: (rootNode) => goParseWithRootNode(rootNode),
  csharp: (rootNode) => csharpParseWithRootNode(rootNode),
  php: (rootNode) => phpParseWithRootNode(rootNode),
  swift: (rootNode) => swiftParseWithRootNode(rootNode),
  shell: (rootNode) => shellParseWithRootNode(rootNode),
  c: (rootNode) => cParseWithRootNode(rootNode),
  cpp: (rootNode) => cppParseWithRootNode(rootNode),
  java: (rootNode) => javaParseWithRootNode(rootNode),
  kotlin: (rootNode) => kotlinParseWithRootNode(rootNode),
  ruby: (rootNode) => rubyParseWithRootNode(rootNode),
  rust: (rootNode) => rustParseWithRootNode(rootNode),
};

// ─── Per-file facts: ONE source of truth for scan, save and L3 ────────────
// The scan, reindexFile (after every save) and L3 (checking the content being
// saved) all record a file's external refs, databases, SQL queries and LMDB
// refs through these functions, so the three can never disagree.

// External refs of one file (servers/models/services/binaries/ports). Parser
// refs and code listeners are authoritative over generic text detection: the
// global external_refs table is keyed by (kind, locator), so the richer ref
// must win. Parser refs FIRST, generic ones only where kind+locator is new.
export function collectExternalRefs(content, language, analysis) {
  const _ext = detectExternalRefs(content, language);
  const _parserExt = (analysis.external_refs || []).map(r => ({
    kind: r.kind, name: r.name, locator: r.locator, line: r.line,
    extra: r.extra == null ? null : (typeof r.extra === 'string' ? r.extra : JSON.stringify(r.extra)),
  }));
  // Code listeners (app.listen / createServer().listen) → role='listen' refs,
  // same shape as an nginx `listen`; locator host:port (host 0.0.0.0 when not
  // a literal; port '?' when env-only, stored honestly and never matched).
  for (const L of (analysis.listeners || [])) {
    const host = L.host || '0.0.0.0';
    const locator = L.port != null ? `${host}:${L.port}` : `${host}:?`;
    _parserExt.push({
      kind: 'server', name: locator, locator, line: L.line,
      extra: JSON.stringify({ role: 'listen', host, port: L.port, port_expr: L.port_expr, source: 'code' }),
    });
  }
  const merged = [];
  const byKL = new Set();
  for (const r of _parserExt) {
    const k = r.kind + '|' + r.locator;
    if (byKL.has(k)) continue;
    byKL.add(k); merged.push(r);
  }
  for (const r of (_ext || [])) {
    const k = r.kind + '|' + r.locator;
    if (byKL.has(k)) continue;
    byKL.add(k); merged.push(r);
  }
  return merged;
}

// Writer for one project's per-file DB facts. Database identity is
// (project_id, path_or_uri): existing rows are reused, new paths get a row
// with a synthetic 99.N address. Each SQL query is attributed to the handle it
// runs on: receiver matches a known handle → that db; else exactly one
// SQL-shaped db in the file → that one; else NULL (no guessing — L3 reports it).
export function makeFactWriter(db, projectId) {
  const insertDatabase = db.prepare('INSERT INTO databases (project_id, address, name, type, path_or_uri, extra) VALUES (?, ?, ?, ?, ?, ?)');
  const insertSqlQuery = db.prepare('INSERT INTO sql_queries (file_id, line, method, sql, is_dynamic, inferred_database_id) VALUES (?, ?, ?, ?, ?, ?)');
  const insertLmdbRef = db.prepare('INSERT INTO lmdb_subdb_refs (file_id, line, name, inferred_database_id) VALUES (?, ?, ?, ?)');
  const insertDbConn = db.prepare('INSERT INTO db_connections (file_id, database_id, line) VALUES (?, ?, ?)');
  const upsertExtRef = db.prepare(
    'INSERT INTO external_refs (kind, name, locator, version, extra) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(kind, locator) DO UPDATE SET ' +
    '  name  = excluded.name, ' +
    '  extra = COALESCE(excluded.extra, external_refs.extra) ' +
    'WHERE external_refs.name != excluded.name ' +
    '   OR (excluded.extra IS NOT NULL AND IFNULL(external_refs.extra, \'\') != excluded.extra)'
  );
  const getExtRefId = db.prepare('SELECT id FROM external_refs WHERE kind = ? AND locator = ?');
  const addExtRefProject = db.prepare('INSERT OR IGNORE INTO external_ref_projects (external_ref_id, project_id) VALUES (?, ?)');
  const insertFileExtRef = db.prepare('INSERT INTO file_external_refs (file_id, external_ref_id, line) VALUES (?, ?, ?)');
  const fileLmdb = db.prepare(`
    SELECT d.id FROM databases d
    JOIN db_connections dc ON dc.database_id = d.id
    WHERE d.project_id = ? AND dc.file_id = ? AND d.type = 'lmdb'
    LIMIT 1`);

  const dbByPath = new Map();
  for (const r of db.prepare('SELECT id, path_or_uri FROM databases WHERE project_id = ?').all(projectId)) {
    if (r.path_or_uri != null) dbByPath.set(r.path_or_uri, r.id);
  }
  let dbCounter = db.prepare('SELECT COUNT(*) AS c FROM databases WHERE project_id = ?').get(projectId).c;

  return function writeFileFacts(fileId, { databases = [], sql_queries = [], lmdb_subdbs = [], external_refs = [] } = {}) {
    for (const er of external_refs) {
      upsertExtRef.run(er.kind, er.name, er.locator, er.version ?? null, er.extra ?? null);
      const row = getExtRefId.get(er.kind, er.locator);
      if (row) {
        addExtRefProject.run(row.id, projectId);
        insertFileExtRef.run(fileId, row.id, er.line ?? null);
      }
    }
    const handleVarToDbId = new Map();
    const sqlDbIds = [];
    for (const dbDecl of databases) {
      let dbId = dbByPath.get(dbDecl.path_or_uri);
      if (!dbId) {
        dbCounter += 1;
        const r = insertDatabase.run(projectId, `99.${dbCounter}`, dbDecl.name, dbDecl.type, dbDecl.path_or_uri, dbDecl.extra ?? null);
        dbId = r.lastInsertRowid;
        dbByPath.set(dbDecl.path_or_uri, dbId);
      }
      insertDbConn.run(fileId, dbId, dbDecl.line ?? null);
      if (dbDecl.handle_var) handleVarToDbId.set(dbDecl.handle_var, dbId);
      if (['sqlite', 'postgres', 'mysql', 'duckdb'].includes(dbDecl.type)) sqlDbIds.push(dbId);
    }
    for (const q of sql_queries) {
      let inferredDbId = null;
      if (q.receiver && handleVarToDbId.has(q.receiver)) inferredDbId = handleVarToDbId.get(q.receiver);
      else if (sqlDbIds.length === 1) inferredDbId = sqlDbIds[0];
      insertSqlQuery.run(fileId, q.line ?? null, q.method ?? null, q.sql, q.dynamic ? 1 : 0, inferredDbId);
    }
    const lmdbDbId = fileLmdb.get(projectId, fileId)?.id ?? null;
    for (const ref of lmdb_subdbs) insertLmdbRef.run(fileId, ref.line ?? null, ref.name, lmdbDbId);
  };
}

const FILE_FACT_TABLES = ['db_connections', 'sql_queries', 'lmdb_subdb_refs', 'file_external_refs'];
function clearFileFacts(db, fileId) {
  for (const t of FILE_FACT_TABLES) db.prepare(`DELETE FROM ${t} WHERE file_id = ?`).run(fileId);
}
function gcUnusedDatabases(db, projectId) {
  db.prepare(`DELETE FROM databases WHERE project_id = ?
                AND id NOT IN (SELECT DISTINCT database_id FROM db_connections)`).run(projectId);
}

// L3 against the content being SAVED. On a separate connection, inside a
// transaction: replace this file's DB facts with those parsed from `content`,
// let fn(conn) (the adapters) read them, then roll back. Other writers simply
// wait (busy timeout) — nothing of theirs can be swept into this rollback.
// A file outside any project, or content that does not parse, runs fn on the
// normal connection (nothing to substitute).
export async function withBufferFacts(absPath, content, fn) {
  const base = getDb();
  absPath = path.resolve(absPath);
  const row = base.prepare('SELECT id, project_id FROM files WHERE abs_path = ?').get(absPath);
  let a = null;
  if (row) { try { a = await analyzeContent(absPath, content); } catch {} }
  if (!row || !a || !a.analysis || a.analysis.parse_error) return fn(base);

  let ext = [];
  try { ext = collectExternalRefs(content, a.language, a.analysis); } catch {}
  const conn = new Database(base.name, { timeout: 5000 });
  conn.pragma('foreign_keys = ON');
  conn.exec('BEGIN IMMEDIATE');
  try {
    clearFileFacts(conn, row.id);
    makeFactWriter(conn, row.project_id)(row.id, {
      databases: a.analysis.databases || [],
      sql_queries: a.analysis.sql_queries || [],
      lmdb_subdbs: a.analysis.lmdb_subdbs || [],
      external_refs: ext,
    });
    return await fn(conn);
  } finally {
    try { conn.exec('ROLLBACK'); } catch {}
    try { conn.close(); } catch {}
  }
}

// Re-index ONE file from its current content: what a scan does for that file,
// without walking the project. Runs after every save (read_file commit) and
// after write_file creates a file, so the index never lags behind disk. Every
// language with a scanner parser is covered. Other files' broken imports that
// this file now satisfies are re-linked (e.g. a module created after the file
// importing it). Addresses stay with the scan (addressing is project-wide).
export async function reindexFile(absPath, content) {
  const db = getDb();
  absPath = path.resolve(absPath);
  const findRow = db.prepare(`
    SELECT f.id, f.project_id, f.address, f.rel_path, p.root_path
    FROM files f JOIN projects p ON p.id = f.project_id
    WHERE f.abs_path = ?`);
  let row = findRow.get(absPath);
  if (!row) {
    // Inside a project folder but never indexed (added by other means): file it
    // under the deepest project whose folder contains it, then index it.
    const owner = db.prepare(`
      SELECT id, root_path FROM projects
      WHERE root_path NOT LIKE 'unknown://%' AND (? = root_path OR substr(?, 1, length(root_path) + 1) = root_path || '/')
      ORDER BY length(root_path) DESC LIMIT 1`).get(absPath, absPath);
    if (!owner) return { reindexed: false, reason: 'file not in any project' };
    db.prepare(`INSERT INTO files (project_id, directory_id, address, name, rel_path, abs_path, language, category,
                  parse_status, is_readable_text, verification_status, version, present_on_disk)
                VALUES (?, NULL, 'pending', ?, ?, ?, NULL, 'pending', 'pending', 1, 'unverified', 0, 1)`)
      .run(owner.id, path.basename(absPath), absPath.slice(owner.root_path.length + 1), absPath);
    row = findRow.get(absPath);
  }
  const rootPath = row.root_path.startsWith('unknown://') ? path.dirname(absPath) : row.root_path;

  // A file created by write_file (or found later) has no coordinate yet:
  // give it the next free letter in its folder, creating folder rows as needed.
  if ((!row.address || row.address === 'pending') && !row.root_path.startsWith('unknown://')) {
    const relDir = row.rel_path && row.rel_path.includes('/') ? row.rel_path.slice(0, row.rel_path.lastIndexOf('/')) : '';
    const dir = ensureDirRow(db, row.project_id, relDir);
    const letter = nextChildLetter(db, row.project_id, dir.address);
    const address = dir.address ? `${dir.address}.${letter}` : letter;
    db.prepare('UPDATE files SET address = ?, directory_id = ? WHERE id = ?').run(address, dir.id, row.id);
    row = { ...row, address };
  }

  const detection = detectLanguage(absPath);
  const cls = classifyForDb(detection);
  if (!cls) return { reindexed: false, reason: 'unrecognized file type' };
  if (content == null && cls.is_readable_text) content = readSafe(absPath);
  const stat = statSafe(absPath);
  const byteSize = stat?.size ?? (content != null ? Buffer.byteLength(content, 'utf8') : 0);
  const lineCount = content == null ? null : (content.length === 0 ? 0 : content.split('\n').length);

  let analysis = null, parser = null, parseStatus = cls.parse_status;
  if (cls.category === 'supported' && content != null) {
    try {
      const a = await analyzeContent(absPath, content);
      if (a) { analysis = a.analysis; parser = a.parser; }
      if (!analysis || analysis.parse_error) parseStatus = 'parse_error';
    } catch { parseStatus = 'parse_error'; }
  }
  const parsedOk = !!analysis && parseStatus !== 'parse_error';
  const fileAddr = row.address && row.address !== 'pending' ? row.address : String(row.id);
  const globalFile = db.prepare('SELECT id FROM files WHERE abs_path = ? LIMIT 1');
  let moduleCount = 0, importCount = 0;

  db.transaction(() => {
    db.prepare(`UPDATE files SET language = ?, category = ?, parse_status = ?, is_readable_text = ?,
                  line_count = ?, byte_size = ?, est_tokens = ?, last_modified = ?, present_on_disk = 1
                WHERE id = ?`)
      .run(cls.language, cls.category, parseStatus, cls.is_readable_text, lineCount, byteSize,
           estimateTokens(byteSize), stat ? stat.mtime.toISOString() : null, row.id);
    if (!parsedOk) return;

    db.prepare('DELETE FROM methods WHERE module_id IN (SELECT id FROM modules WHERE file_id = ?)').run(row.id);
    db.prepare('DELETE FROM modules WHERE file_id = ?').run(row.id);
    db.prepare('DELETE FROM imports WHERE file_id = ?').run(row.id);
    const insModule = db.prepare('INSERT INTO modules (file_id, address, name, kind, line_start, line_end) VALUES (?, ?, ?, ?, ?, ?)');
    const insMethod = db.prepare('INSERT INTO methods (module_id, address, name, kind, line_start, line_end) VALUES (?, ?, ?, ?, ?, ?)');
    (analysis.modules || []).forEach((mod, i) => {
      const modAddr = `${fileAddr}.${i + 1}`;
      const modId = insModule.run(row.id, modAddr, mod.name, mod.kind, mod.line_start, mod.line_end).lastInsertRowid;
      (mod.methods || []).forEach((m, j) => insMethod.run(modId, `${modAddr}.${j + 1}`, m.name, m.kind, m.line_start, m.line_end));
      moduleCount += 1;
    });

    // Imports: same resolution rules as the scan's second pass.
    const insImport = db.prepare('INSERT INTO imports (file_id, import_path, resolved_file_id, is_external, line, edge_kind) VALUES (?, ?, ?, ?, ?, ?)');
    for (const imp of (analysis.imports || [])) {
      if (!imp.import_path) continue;
      const looksLocal = imp.import_path.startsWith('.') || imp.import_path.startsWith('/');
      let resolvedId = null;
      if (parser.resolveImport) {
        try {
          const rp = parser.resolveImport(imp.import_path, absPath, fs, path, rootPath);
          if (rp) resolvedId = globalFile.get(rp)?.id ?? null;
        } catch {}
      }
      let isLocal = looksLocal || !!resolvedId;
      if (!isLocal && parser.isLocalModule) {
        try { isLocal = !!parser.isLocalModule(imp.import_path, absPath, fs, path, rootPath); } catch {}
      }
      insImport.run(row.id, imp.import_path, resolvedId, isLocal ? 0 : 1, imp.line ?? null, 'import');
      importCount += 1;
    }

    // Databases, SQL queries, LMDB refs, external refs: same writer as the
    // scan, so L3 and the topology see exactly what is on disk now.
    clearFileFacts(db, row.id);
    let ext = [];
    try { ext = collectExternalRefs(content, cls.language, analysis); } catch {}
    makeFactWriter(db, row.project_id)(row.id, {
      databases: analysis.databases || [],
      sql_queries: analysis.sql_queries || [],
      lmdb_subdbs: analysis.lmdb_subdbs || [],
      external_refs: ext,
    });
    gcUnusedDatabases(db, row.project_id);

    // Fingerprint only after a full re-index, so the scan's unchanged-file
    // shortcut never skips a file whose imports or DB facts were not refreshed.
    db.prepare('UPDATE files SET content_hash = ?, parser_version = ? WHERE id = ?')
      .run(createHash('sha256').update(content, 'utf8').digest('hex'), PARSER_VERSION, row.id);
  })();

  // Re-link: broken imports elsewhere in the project that this file now satisfies.
  let relinked = 0;
  const stem = path.basename(absPath).replace(/\.[^.]+$/, '');
  const key = (stem === 'index' || stem === '__init__' || stem === 'mod') ? path.basename(path.dirname(absPath)) : stem;
  if (key) {
    const cands = db.prepare(`
      SELECT i.id, i.import_path, f.abs_path AS from_abs
      FROM imports i JOIN files f ON f.id = i.file_id
      WHERE f.project_id = ? AND i.file_id != ? AND i.resolved_file_id IS NULL
        AND instr(i.import_path, ?) > 0`).all(row.project_id, row.id, key);
    const setRes = db.prepare('UPDATE imports SET resolved_file_id = ?, is_external = 0 WHERE id = ?');
    for (const c of cands) {
      try {
        const det2 = detectLanguage(c.from_abs);
        if (!det2 || det2.kind !== 'supported') continue;
        const p2 = await getParser(det2.language, det2.parserFile);
        if (!p2 || !p2.resolveImport) continue;
        if (p2.resolveImport(c.import_path, c.from_abs, fs, path, rootPath) === absPath) {
          setRes.run(row.id, c.id);
          relinked += 1;
        }
      } catch {}
    }
  }

  return { reindexed: true, language: cls.language, parse_status: parseStatus,
           modules: moduleCount, imports: importCount, relinked };
}

// The scanner's parse of one file's text, without a scan: L3 uses this to read
// the imports of the content being SAVED (lib/import_check.js). Same detection,
// parser and shared-parse path as scanProject. Returns { language, parser,
// analysis } or null for files that have no parser.
export async function analyzeContent(absPath, content) {
  const det = detectLanguage(absPath, content);          // content: a .h being saved decides C / C++
  if (!det || det.kind !== 'supported') return null;
  const parser = await getParser(det.language, det.parserFile);
  if (!parser) return null;
  const sharedFn = SHARED_PARSERS[det.language];
  let analysis;
  if (sharedFn) {
    const { rootNode } = await parseTreeAsync(content, det.language, absPath);   // absPath: dialect grammar (.cu .metal .m ...)
    analysis = sharedFn(rootNode, content);
  } else {
    analysis = parser.parseFile(content);
  }
  return { language: det.language, parser, analysis };
}

// ─── Concurrency control ─────────────────────────────────────────────────

const _activeScans = new Map();   // userId → { startedAt, startedAtMs, expectedMs }
const STALE_LOCK_MS = 10 * 60 * 1000;

function lockKey(userId) {
  // Sandbox: every user is "default", so scope the lock to the caller's slot,
  // or one user's scan would block everyone else's.
  const slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir;
  return slot ? `${slot}|${userId || 'default'}` : (userId || 'default');
}

function tryAcquireScanLock(userId, expectedMs) {
  const key = lockKey(userId);
  const existing = _activeScans.get(key);
  if (existing) {
    const ageMs = Date.now() - existing.startedAtMs;
    if (ageMs < STALE_LOCK_MS) {
      const progressPct = existing.expectedMs
        ? Math.min(99, Math.floor((ageMs / existing.expectedMs) * 100))
        : null;
      return {
        acquired: false,
        existing_started_at: existing.startedAt,
        existing_elapsed_ms: ageMs,
        expected_total_ms: existing.expectedMs,
        progress_pct: progressPct,
      };
    }
    console.warn(`[scan] Overriding stale lock for user=${key} (age ${Math.round(ageMs/1000)}s)`);
  }
  _activeScans.set(key, {
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    expectedMs: expectedMs || null,
  });
  return { acquired: true };
}

function releaseScanLock(userId) {
  _activeScans.delete(lockKey(userId));
}

export function listActiveScans(userId) {
  const out = [];
  for (const [uid, info] of _activeScans.entries()) {
    if (userId && uid !== lockKey(userId)) continue;
    const _slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir;
    if (_slot && !uid.startsWith(_slot + '|')) continue;
    out.push({
      user_id: uid,
      started_at: info.startedAt,
      elapsed_ms: Date.now() - info.startedAtMs,
    });
  }
  return out;
}

// ─── Address helpers ─────────────────────────────────────────────────────

// Inverse of letterFor: 'a' → 0, 'z' → 25, 'aa' → 26.
function letterIndex(s) {
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 96);
  return n - 1;
}

// Next free letter among a folder's children (subfolders + files share it).
function nextChildLetter(db, projectId, parentAddr) {
  const rows = [
    ...db.prepare('SELECT address FROM directories WHERE project_id = ?').all(projectId),
    ...db.prepare("SELECT address FROM files WHERE project_id = ? AND address != 'pending'").all(projectId),
  ];
  let max = -1;
  for (const { address } of rows) {
    if (!address) continue;
    let rest;
    if (parentAddr === '') rest = address;
    else if (address.startsWith(parentAddr + '.')) rest = address.slice(parentAddr.length + 1);
    else continue;
    if (/^[a-z]+$/.test(rest)) max = Math.max(max, letterIndex(rest));
  }
  return letterFor(max + 1);
}

// Folder row (and coordinate) for relDir, creating missing folders down from the root.
function ensureDirRow(db, projectId, relDir) {
  if (!relDir) return { id: null, address: '' };
  const hit = db.prepare('SELECT id, address FROM directories WHERE project_id = ? AND rel_path = ?').get(projectId, relDir);
  if (hit) return hit;
  const parentRel = relDir.includes('/') ? relDir.slice(0, relDir.lastIndexOf('/')) : '';
  const parent = ensureDirRow(db, projectId, parentRel);
  const letter = nextChildLetter(db, projectId, parent.address);
  const address = parent.address ? `${parent.address}.${letter}` : letter;
  const r = db.prepare('INSERT INTO directories (project_id, parent_id, address, name, rel_path) VALUES (?, ?, ?, ?, ?)')
    .run(projectId, parent.id, address, path.basename(relDir), relDir);
  return { id: r.lastInsertRowid, address };
}

function letterFor(n) {
  let s = '';
  n += 1;
  while (n > 0) {
    n -= 1;
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return s;
}

// ─── File-level helpers ──────────────────────────────────────────────────

function readSafe(filePath) {
  // A supported (parseable) file above LARGE_FILE_BYTES is never loaded whole:
  // it is queued for the step-wise indexer (see LARGE FILE INDEXER) and the
  // caller gets "no content", so the scan files its row without parsing it.
  try {
    const size = fs.statSync(filePath).size;
    if (size > LARGE_FILE_BYTES && detectLanguage(filePath).kind === 'supported') {
      enqueueLargeFile(filePath, size);
      return null;
    }
  } catch { /* fall through to the normal read */ }
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return null; }
}
function statSafe(filePath) {
  try { return fs.statSync(filePath); } catch { return null; }
}

function classifyForDb(detection) {
  switch (detection.kind) {
    case 'supported':
      return { category: 'supported', parse_status: 'parsed',
               is_readable_text: 1, language: detection.language };
    case 'coming_soon':
      return { category: 'coming_soon', parse_status: 'pending_language_support',
               is_readable_text: 1, language: detection.language };
    case 'opaque':
      return { category: detection.isBinary ? 'opaque_binary' : 'opaque_text',
               parse_status: 'not_analysed',
               is_readable_text: detection.isBinary ? 0 : 1,
               language: detection.language };
    default:
      return null;
  }
}

// ─── Walk ────────────────────────────────────────────────────────────────

function walk(rootAbs) {
  const directories = [];
  const files = [];

  function recurse(absDir, relDir, parentRelDir) {
    const dirName = relDir === '' ? path.basename(rootAbs) : path.basename(relDir);
    if (relDir !== '' && (isIgnoredDir(dirName, absDir) || isVenvInternal(dirName, path.dirname(absDir)))) return;
    directories.push({ absPath: absDir, relPath: relDir, parentRelPath: parentRelDir, name: dirName });

    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }

    for (const entry of entries) {
      const entryAbs = path.join(absDir, entry.name);
      const entryRel = relDir === '' ? entry.name : path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        recurse(entryAbs, entryRel, relDir);
      } else if (entry.isFile()) {
        if (isIgnoredFile(entry.name)) continue;
        const detection = detectLanguage(entryAbs);
        if (detection.kind === 'unrecognized') continue;
        files.push({
          absPath: entryAbs,
          relPath: entryRel,
          dirRelPath: relDir,
          name: entry.name,
          detection,
        });
      }
    }
  }

  recurse(rootAbs, '', null);
  return { directories, files };
}

// ─── Main scan ───────────────────────────────────────────────────────────

import { detectExternalRefs } from './external_detect.js';
import { beginScan, endScan, parseInPool } from './scan_pool.js';   // PARALLEL_SCAN_20261119
import Database from 'better-sqlite3';

// Project names are UNIQUE in the DB. Return `desired` if free (or already
// owned by excludeId), otherwise the first free "desired-N".
function uniqueProjectName(db, desired, excludeId = null) {
  const taken = (n) => {
    const row = db.prepare('SELECT id FROM projects WHERE name = ?').get(n);
    return !!row && row.id !== excludeId;
  };
  if (!taken(desired)) return desired;
  for (let i = 2; ; i++) {
    const candidate = `${desired}-${i}`;
    if (!taken(candidate)) return candidate;
  }
}

// Parse memory between files. node-tree-sitter frees a discarded tree only
// after control returns to the event loop, and V8 does not count that native
// memory, so a scan loop that never yields keeps every file's tree alive
// (llama.cpp, 2762 files: 5.3 GB). Before each file: one event-loop turn, and
// a collection whenever the process has grown by GC_STEP_BYTES since the last.
const GC_STEP_BYTES = 256 * 1024 * 1024;
let _rssAtLastGc = 0;
const _turn = () => new Promise((resolve) => setImmediate(resolve));
export async function releaseParseMemory() {
  if (typeof global.gc === 'function' && process.memoryUsage.rss() - _rssAtLastGc > GC_STEP_BYTES) {
    global.gc();
    await _turn();          // deferred tree finalizers run here
    global.gc();
    _rssAtLastGc = process.memoryUsage.rss();
  }
  await _turn();
}



export async function scanProject(rootPath, projectName, opts = {}) {
  const startMs = Date.now();
  const db = getDb();
  const userId = opts.userId || process.env.MCP_USER_ID || 'default';

  rootPath = path.resolve(rootPath);
  if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
    throw new Error(`Not a directory: ${rootPath}`);
  }
  // A folder inside a Python venv belongs to that venv: the venv is the project root.
  rootPath = venvRootFor(rootPath, sandboxCeiling()) || rootPath;
  const nameGiven = !!projectName;
  projectName = projectName || path.basename(rootPath);

  // Per-user scan lock
  const lock = tryAcquireScanLock(userId, opts.expectedMs);
  if (!lock.acquired) {
    return {
      ok: false,
      reason: 'already_running',
      user_id: userId,
      root_path: rootPath,
      project_name: projectName,
      started_at: lock.existing_started_at,
      elapsed_ms: lock.existing_elapsed_ms,
      expected_total_ms: lock.expected_total_ms,
      progress_pct: lock.progress_pct,
      message: lock.progress_pct !== null
        ? `Scan already in progress for user ${userId} (${lock.progress_pct}% complete, ~${Math.max(0, Math.round((lock.expected_total_ms - lock.existing_elapsed_ms)/1000))}s remaining). Do not retry; wait for completion.`
        : `Scan already in progress for user ${userId} (started ${Math.round(lock.existing_elapsed_ms/1000)}s ago). Do not retry; wait for completion.`,
    };
  }

  // Project upsert + RECONCILE prior data (never wipe files).
  // This runs BEFORE the try/finally below, so on any error release the
  // scan lock here, otherwise it stays held until STALE_LOCK_MS.
  let projectId, scanId, nameNote = null;
  try {
    const existing = db.prepare('SELECT id, name FROM projects WHERE root_path = ?').get(rootPath);
    // Rescan with no explicit name: keep the project's current name.
    if (existing && !nameGiven) projectName = existing.name;
    const freeName = uniqueProjectName(db, projectName, existing ? existing.id : null);
    if (freeName !== projectName) {
      nameNote = `Another project already uses the name '${projectName}', so this one was registered as '${freeName}'.`;
      projectName = freeName;
    }
    if (existing) {
      projectId = existing.id;
      db.prepare("UPDATE projects SET name = ?, updated_at = datetime('now') WHERE id = ?")
        .run(projectName, projectId);
      // RECONCILE, never wipe files. files rows are the stable identity that
      // file_content / file_versions hang off (ON DELETE CASCADE) — deleting
      // them would destroy the content store + version history.
      //
      // CRITICAL — DB-derived data (databases, db_connections, sql_queries,
      // lmdb_subdb_refs) is NO LONGER wiped project-wide here. The skip-gate
      // below leaves unchanged files un-reparsed, so a project-wide wipe would
      // permanently delete the DB picture of every skipped file (it is only
      // repopulated in the per-file parse path, which skips never reach). So:
      //   - directories: safe to wipe (re-addressed fresh each scan, nothing
      //     hangs off them).
      //   - databases / db_connections / sql_queries / lmdb_subdb_refs: cleared
      //     PER FILE inside the parse path (so a re-parsed file refreshes its own
      //     rows and a skipped file keeps them), with an end-of-scan GC removing
      //     databases that no longer have any connection. Mirrors how modules are
      //     handled.
      //   - files: mark ALL present_on_disk=0 now; the walk below flips back to
      //     1 (via upsert) for every file found. Anything still 0 at the end
      //     genuinely vanished from disk — kept, not deleted.
      db.prepare('DELETE FROM directories WHERE project_id = ?').run(projectId);
      db.prepare('UPDATE files SET present_on_disk = 0 WHERE project_id = ?').run(projectId);
    } else {
      const r = db.prepare('INSERT INTO projects (name, root_path) VALUES (?, ?)')
        .run(projectName, rootPath);
      projectId = r.lastInsertRowid;
    }
    scanId = db.prepare('INSERT INTO scans (project_id) VALUES (?)').run(projectId).lastInsertRowid;
  } catch (e) {
    releaseScanLock(userId);
    throw e;
  }

  const summary = {
    files_total: 0, files_parsed: 0, files_pending_lang: 0,
    files_opaque: 0, files_skipped: 0, files_errored: 0, files_unchanged: 0,
  };

  try {
    const { directories, files } = walk(rootPath);

    // ── Insert directories with addresses ──
    // ADDRESSING SCHEME (letters = dirs, numbers = files): a directory's
    // address segment is always a LETTER (a, b, ... z, aa, ...) and that
    // letter prefixes everything underneath it. A file's own (final) segment
    // is always a NUMBER. So directories and files can NEVER collide, and you
    // can tell at a glance: letter segment = dir, trailing number = file.
    // e.g. a.c.2 = file #2 in subdir c of top-level dir a.
    directories.sort((a, b) => {
      const da = a.relPath.split(path.sep).filter(Boolean).length;
      const db_ = b.relPath.split(path.sep).filter(Boolean).length;
      if (da !== db_) return da - db_;
      return a.relPath.localeCompare(b.relPath);
    });

    const dirIdByRelPath = new Map();
    const dirAddressByRelPath = new Map();
    const dirChildCounters = new Map();
    dirAddressByRelPath.set('', '');

    const insertDir = db.prepare(
      'INSERT INTO directories (project_id, parent_id, address, name, rel_path) VALUES (?, ?, ?, ?, ?)'
    );

    for (const d of directories) {
      if (d.relPath === '') continue;
      const parentAddr = dirAddressByRelPath.get(d.parentRelPath ?? '') ?? '';
      const counterKey = d.parentRelPath ?? '';
      const idx = (dirChildCounters.get(counterKey) ?? 0);   // 0-based for letterFor
      dirChildCounters.set(counterKey, idx + 1);
      const letter = letterFor(idx);                          // a, b, c, ...
      const addr = parentAddr === '' ? letter : `${parentAddr}.${letter}`;
      dirAddressByRelPath.set(d.relPath, addr);

      const parentId = d.parentRelPath ? dirIdByRelPath.get(d.parentRelPath) ?? null : null;
      const r = insertDir.run(projectId, parentId, addr, d.name, d.relPath);
      dirIdByRelPath.set(d.relPath, r.lastInsertRowid);
    }

    // ── Sort files for deterministic addressing ──
    files.sort((a, b) => {
      if (a.dirRelPath !== b.dirRelPath) return a.dirRelPath.localeCompare(b.dirRelPath);
      const aSupported = a.detection.kind === 'supported' ? 0 : 1;
      const bSupported = b.detection.kind === 'supported' ? 0 : 1;
      if (aSupported !== bSupported) return aSupported - bSupported;
      return a.name.localeCompare(b.name);
    });

    // ── Per-file: read → parse → write → drop ──
    // UPSERT on abs_path so an existing file keeps its id (and its
    // file_content / file_versions). present_on_disk flips back to 1 here.
    const upsertFile = db.prepare(`
      INSERT INTO files
        (project_id, directory_id, address, name, rel_path, abs_path,
         language, category, parse_status, is_readable_text,
         line_count, byte_size, est_tokens, last_modified,
         verification_status, version, present_on_disk)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)
      ON CONFLICT(abs_path) DO UPDATE SET
        project_id    = excluded.project_id,
        directory_id  = excluded.directory_id,
        address       = excluded.address,
        name          = excluded.name,
        rel_path      = excluded.rel_path,
        language      = excluded.language,
        category      = excluded.category,
        parse_status  = excluded.parse_status,
        is_readable_text = excluded.is_readable_text,
        line_count    = excluded.line_count,
        byte_size     = excluded.byte_size,
        est_tokens    = excluded.est_tokens,
        last_modified = excluded.last_modified,
        present_on_disk = 1
    `);
    const getFileId = db.prepare('SELECT id FROM files WHERE abs_path = ?');
    // Clear prior per-file structure (the row persists; its modules/methods
    // are re-derived each scan). Methods cascade via their module FK. DB-derived
    // rows are cleared here too (not project-wide) so skipped files keep theirs.
    const clearModules = db.prepare('DELETE FROM modules WHERE file_id = ?');
    const clearImports = db.prepare('DELETE FROM imports WHERE file_id = ?');
    const clearDbConns = db.prepare('DELETE FROM db_connections WHERE file_id = ?');
    const clearSqlQueries = db.prepare('DELETE FROM sql_queries WHERE file_id = ?');
    const clearLmdbRefs = db.prepare('DELETE FROM lmdb_subdb_refs WHERE file_id = ?');
    const clearFileExtRefs = db.prepare('DELETE FROM file_external_refs WHERE file_id = ?');
    // STEP 5 gate: read stored content_hash + parser_version + module count to
    // decide skip. A file is only skipped when content AND parser version are
    // both unchanged — so a PARSER_VERSION bump forces a one-time re-parse of
    // every file, the clean rollout path for detection-logic changes.
    const getHashAndModCount = db.prepare('SELECT content_hash AS h, parser_version AS pv, (SELECT COUNT(*) FROM modules WHERE file_id = files.id) AS mc FROM files WHERE id = ?');
    // Record both the content hash and the parser version that produced this
    // parse, so the next scan's gate can compare against the current version.
    const setContentHash = db.prepare('UPDATE files SET content_hash = ?, parser_version = ? WHERE id = ?');
    // Unchanged (skipped) files that still have unresolved imports: re-linked
    // after the second pass, since a file added in this scan may satisfy them.
    const hasUnresolved = db.prepare('SELECT 1 FROM imports WHERE file_id = ? AND resolved_file_id IS NULL LIMIT 1');
    const relinkLater = [];
    const insertModule = db.prepare(
      'INSERT INTO modules (file_id, address, name, kind, line_start, line_end) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const insertMethod = db.prepare(
      'INSERT INTO methods (module_id, address, name, kind, line_start, line_end) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const updateFileStatus = db.prepare(
      'UPDATE files SET parse_status = ?, verification_status = ? WHERE id = ?'
    );

    const fileCountersByDir = new Map();
    const fileIdByAbsPath = new Map();
    // Cross-project fallback: an import can resolve to a real file that lives
    // outside this project's root but is already scanned under another project.
    // Look it up globally by abs_path so the edge resolves instead of dangling.
    const globalFileByAbsPath = db.prepare('SELECT id FROM files WHERE abs_path = ? LIMIT 1');
    const externalRefsByFile = new Map();  // fileId -> [{kind,name,locator,line,extra}]
    // Lightweight pending-resolution data: just imports + databases per file.
    // Modules/methods already written, content already dropped.
    const pendingResolution = new Map();   // fileId → { imports: [...], databases: [...], parserName, fromAbsFile }

    const parseJobs = [];   // PARALLEL_SCAN_20261119: filled by the loop, parsed in the pool after it
    const _tm = process.env.SCAN_TIMING === '1' ? (k) => console.error(`[scan-timing] ${k} ${Date.now() - startMs} ms`) : () => {};   // SCANTIMING_20261119
    _tm('loop-start');
    for (const f of files) {
      await releaseParseMemory();   // free the previous file's tree (see releaseParseMemory)
      summary.files_total += 1;
      // PROGRESS_WIDGET_20261120: mapping progress for the clone progress view
      if (opts.onProgress && (summary.files_total % 50 === 0 || summary.files_total === files.length)) {
        try { opts.onProgress('map', summary.files_total, files.length); } catch {}
      }
      const cls = classifyForDb(f.detection);
      if (!cls) { summary.files_skipped += 1; continue; }

      const dirAddr = dirAddressByRelPath.get(f.dirRelPath) ?? '';
      // Coordinates: letters name LOCATION (folders and files), numbers only
      // ever mean "inside a file" (segments). A folder's files continue the
      // same letter counter after its subfolders, so the two never collide:
      // a folder with 2 subfolders and 3 files reads  a/ b/ c d e.
      const idx = dirChildCounters.get(f.dirRelPath) ?? 0;
      dirChildCounters.set(f.dirRelPath, idx + 1);
      const fileAddr = dirAddr === '' ? letterFor(idx) : `${dirAddr}.${letterFor(idx)}`;

      const stat = statSafe(f.absPath);
      const byteSize = stat?.size ?? 0;
      const lastModified = stat ? stat.mtime.toISOString() : null;
      const estTokens = estimateTokens(byteSize);

      // Read file content (skip for binary). This is the only point we hold content.
      let content = null;
      let lineCount = null;
      if (cls.is_readable_text) {
        content = readSafe(f.absPath);
        if (content !== null) {
          lineCount = content.length === 0 ? 0 : content.split('\n').length;
        }
      }

      // Upsert file row (keeps id + content/versions if it already existed).
      const dirId = f.dirRelPath ? dirIdByRelPath.get(f.dirRelPath) : null;
      const initialStatus = initialVerificationStatus(cls.category, cls.parse_status);
      upsertFile.run(
        projectId, dirId ?? null, fileAddr, f.name, f.relPath, f.absPath,
        cls.language, cls.category, cls.parse_status, cls.is_readable_text,
        lineCount, byteSize, estTokens, lastModified,
        initialStatus,
      );
      const fileId = getFileId.get(f.absPath).id;
      fileIdByAbsPath.set(f.absPath, fileId);

      // STEP 5 version+hash gate: skip the clear+parse+reinsert ONLY when the
      // file's content is unchanged (stored content_hash matches) AND it was
      // parsed by the CURRENT parser version (stored parser_version matches)
      // AND it already has modules. If detection logic changed (PARSER_VERSION
      // bumped), pv won't match and the file re-parses exactly once. Only gate
      // supported, readable files that have content (so we can hash).
      //
      // Because DB-derived rows are no longer wiped project-wide, a skipped
      // file's databases / db_connections / sql_queries / lmdb_subdb_refs all
      // remain intact here — which is exactly the point of this change.
      if (cls.category === 'supported' && content !== null) {
        const curHash = createHash('sha256').update(content, 'utf8').digest('hex');
        const row = getHashAndModCount.get(fileId);
        if (row && row.h && row.h === curHash && row.pv === PARSER_VERSION && row.mc > 0) {
          summary.files_unchanged += 1;
          summary.files_parsed += 1;  // count it as 'covered' for totals parity
          content = null;  // drop reference for GC
          if (hasUnresolved.get(fileId)) relinkLater.push({ fileId, absPath: f.absPath, detection: f.detection });
          continue;        // keep existing modules/imports/db rows intact
        }
        // changed, never-hashed, or parser-version-stale → record the new hash
        // + current parser version, then fall through to reparse.
        setContentHash.run(curHash, PARSER_VERSION, fileId);
      }

      // Clear stale structure for this (possibly pre-existing) file row. This is
      // the ONLY place DB-derived rows get cleared now — per file, on re-parse.
      clearModules.run(fileId);
      clearImports.run(fileId);
      clearDbConns.run(fileId);
      clearSqlQueries.run(fileId);
      clearLmdbRefs.run(fileId);
      clearFileExtRefs.run(fileId);

      // Parse if supported. PARALLEL_SCAN_20261119: the parse runs in the shared
      // worker pool after this loop (lib/scan_pool.js); here only queue the job.
      if (cls.category === 'supported' && content !== null) {
        content = null;   // the worker reads the file itself
        parseJobs.push({ fileId, fileAddr, absPath: f.absPath, language: f.detection.language, parserFile: f.detection.parserFile, byteSize });
      } else if (cls.category === 'coming_soon') {
        summary.files_pending_lang += 1;
        content = null;
      } else {
        summary.files_opaque += 1;
        content = null;
      }
    }

    // ── Parallel parse (PARALLEL_SCAN_20261119) ──
    // Same writes and status rules as the former inline parse; only the parse
    // itself runs in worker threads. Results are written as they arrive.
    {
      const scanKey = `${userId}:${projectId}:${startMs}`;
      const writeModules = db.transaction((fileId, fileAddr, modules) => {
        modules.forEach((mod, modIdx) => {
          const modAddr = `${fileAddr}.${modIdx + 1}`;
          const mr = insertModule.run(fileId, modAddr, mod.name, mod.kind, mod.line_start, mod.line_end);
          const modId = mr.lastInsertRowid;
          (mod.methods || []).forEach((m, mIdx) => {
            insertMethod.run(modId, `${modAddr}.${mIdx + 1}`, m.name, m.kind, m.line_start, m.line_end);
          });
        });
      });
      _tm(`loop-done jobs=${parseJobs.length}`);
      parseJobs.sort((a, b) => b.byteSize - a.byteSize);   // LARGESTFIRST_20261119: big files start first
      let _pd = 0;   // PROGRESS_WIDGET_20261120: parse progress
      if (opts.onProgress) { try { opts.onProgress('parse', 0, parseJobs.length); } catch {} }
      beginScan(scanKey);
      try {
        await Promise.all(parseJobs.map(async (j) => {
          const res = await parseInPool(scanKey, j);
          _pd++;
          if (opts.onProgress && (_pd % 20 === 0 || _pd === parseJobs.length)) { try { opts.onProgress('parse', _pd, parseJobs.length); } catch {} }
          const fileId = j.fileId;
          if (res.error || res.noParser) {
            updateFileStatus.run('parse_error', 'not_verifiable', fileId);
            summary.files_errored += 1;
            return;
          }
          if (res.externalRefs && res.externalRefs.length) externalRefsByFile.set(fileId, res.externalRefs);
          const analysis = res.analysis;
          if (analysis.parse_error) {
            updateFileStatus.run('parse_error', 'not_verifiable', fileId);
            summary.files_errored += 1;
            return;
          }
          writeModules(fileId, j.fileAddr, analysis.modules);
          if (analysis.imports.length > 0 || analysis.databases.length > 0 ||
              analysis.sql_queries.length > 0 || analysis.lmdb_subdbs.length > 0 ||
              analysis.dynamic_loads.length > 0 || externalRefsByFile.has(fileId)) {
            const parser = await getParser(j.language, j.parserFile);
            pendingResolution.set(fileId, {
              imports: analysis.imports, databases: analysis.databases,
              sql_queries: analysis.sql_queries, lmdb_subdbs: analysis.lmdb_subdbs,
              dynamic_loads: analysis.dynamic_loads,
              parserResolveImport: parser && parser.resolveImport,
              parserIsLocalModule: parser && parser.isLocalModule,
              fromAbsFile: j.absPath,
            });
          }
          summary.files_parsed += 1;
        }));
      } finally {
        endScan(scanKey);
      }
      _tm('parse-done');
    }

    // ── Second pass: resolve imports + record db connections ──
    const insertImport = db.prepare(
      'INSERT INTO imports (file_id, import_path, resolved_file_id, is_external, line, edge_kind) VALUES (?, ?, ?, ?, ?, ?)'
    );


    const writeFileFacts = makeFactWriter(db, projectId);   // same rules as reindexFile / L3
    for (const [fileId, pr] of pendingResolution.entries()) {
      writeFileFacts(fileId, {
        databases: pr.databases || [],
        sql_queries: pr.sql_queries || [],
        lmdb_subdbs: pr.lmdb_subdbs || [],
        external_refs: externalRefsByFile.get(fileId) || [],
      });
      // Imports — resolve against project files.
      //
      // is_external = 0 when the import is local by syntax ('.' or '/'),
      // resolves to a project file, or is rooted in a project package
      // (parser.isLocalModule). Only the rest are external packages.
      // resolved_file_id is set when the import resolves. is_external=0 with
      // resolved_file_id=null is a BROKEN internal import: that's what the
      // missing-import check and L3 verification look for.
      for (const imp of pr.imports) {
        const looksLocal = imp.import_path.startsWith('.') || imp.import_path.startsWith('/');
        let resolvedId = null;
        if (pr.parserResolveImport) {
          const resolvedPath = pr.parserResolveImport(imp.import_path, pr.fromAbsFile, fs, path, rootPath);
          if (resolvedPath) {
            let lookupId = fileIdByAbsPath.get(resolvedPath);
            if (!lookupId) {
              // Not in this project — try the global files table (cross-project).
              const g = globalFileByAbsPath.get(resolvedPath);
              if (g) lookupId = g.id;
            }
            if (lookupId) {
              resolvedId = lookupId;
            }
          }
        }
        const isExternal = (looksLocal || resolvedId ||
          (pr.parserIsLocalModule && pr.parserIsLocalModule(imp.import_path, pr.fromAbsFile, fs, path, rootPath))) ? 0 : 1;
        insertImport.run(fileId, imp.import_path, resolvedId, isExternal, imp.line ?? null, 'import');
      }

      // Plugin-load edges. For each detected readdir-load idiom in this file,
      // resolve the directory it scans to an absolute path, enumerate the files
      // matching the extension filter, and emit a 'load' edge (edge_kind='load')
      // to each one that is a real file in this project. This re-surfaces the
      // connection that modular/plugin loading hides from static import analysis.
      // Resolution is honest: only `path.join(__dirname[, 'a'[, 'b']])` and bare
      // string-literal directory expressions are resolved (relative to the
      // loader file's own directory). Anything runtime-determined yields no edge.
      for (const dl of (pr.dynamic_loads || [])) {
        const loaderDir = path.dirname(pr.fromAbsFile);
        let targetDir = null;
        const expr = (dl.dir_expr || '').trim();
        // path.join(__dirname, 'x', 'y', ...) -> loaderDir/x/y
        const pj = expr.match(/^path\.join\(\s*__dirname\s*(?:,\s*['"]([^'"]+)['"]\s*)*\)$/);
        if (pj) {
          const parts = [...expr.matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]);
          targetDir = path.resolve(loaderDir, ...parts);
        } else if (/^__dirname$/.test(expr)) {
          targetDir = loaderDir;
        } else {
          const lit = expr.match(/^['"]([^'"]+)['"]$/);
          if (lit) targetDir = path.isAbsolute(lit[1]) ? lit[1] : path.resolve(loaderDir, lit[1]);
        }
        if (!targetDir) continue;                 // unresolved -> no guess, no edge
        let entries;
        try { entries = fs.readdirSync(targetDir); } catch { continue; }
        const ext = dl.ext;                       // e.g. '.js' or null (take all)
        for (const entry of entries) {
          if (ext && !entry.endsWith(ext)) continue;
          const full = path.join(targetDir, entry);
          let st; try { st = fs.statSync(full); } catch { continue; }
          if (!st.isFile()) continue;
          // match to a project file by abs_path (in-project first, then global)
          let targetId = fileIdByAbsPath.get(full);
          if (!targetId) { const g = globalFileByAbsPath.get(full); if (g) targetId = g.id; }
          if (!targetId) continue;                // loaded file not indexed -> skip
          if (targetId === fileId) continue;      // don't self-link
          insertImport.run(fileId, full, targetId, 0, dl.line ?? null, 'load');
        }
      }

    }

    _tm('imports-done');
    // ── Re-link unchanged files ──
    // Files skipped as unchanged keep their import rows, but a file added or
    // renamed in THIS scan can now satisfy an import that was unresolved
    // before. Re-resolve those (same rules as the second pass) so the graph
    // doesn't depend on which files happened to change.
    if (relinkLater.length) {
      const getUnresolved = db.prepare('SELECT id, import_path FROM imports WHERE file_id = ? AND resolved_file_id IS NULL');
      const setResolution = db.prepare('UPDATE imports SET resolved_file_id = ?, is_external = ? WHERE id = ?');
      for (const r of relinkLater) {
        let parser;
        try { parser = await getParser(r.detection.language, r.detection.parserFile); } catch { continue; }
        if (!parser || !parser.resolveImport) continue;
        for (const imp of getUnresolved.all(r.fileId)) {
          const looksLocal = imp.import_path.startsWith('.') || imp.import_path.startsWith('/');
          let resolvedId = null;
          try {
            const resolvedPath = parser.resolveImport(imp.import_path, r.absPath, fs, path, rootPath);
            if (resolvedPath) resolvedId = fileIdByAbsPath.get(resolvedPath) || globalFileByAbsPath.get(resolvedPath)?.id || null;
          } catch {}
          const isExternal = (looksLocal || resolvedId ||
            (parser.isLocalModule && parser.isLocalModule(imp.import_path, r.absPath, fs, path, rootPath))) ? 0 : 1;
          setResolution.run(resolvedId, isExternal, imp.id);
        }
      }
      summary.files_relinked = relinkLater.length;
    }

    // ── GC: remove databases that no longer have any connection ──
    // Because we stopped wiping databases project-wide, a database whose last
    // referencing file was deleted (or stopped opening it) would otherwise
    // linger forever. Delete project databases with zero db_connections. SQL
    // queries / lmdb refs that pointed at them were already cleared per file.
    db.prepare(`
      DELETE FROM databases
      WHERE project_id = ?
        AND id NOT IN (SELECT DISTINCT database_id FROM db_connections)
    `).run(projectId);

    _tm('relink+gc-done');
    // ── Finalise scan record ──
    const durationMs = Date.now() - startMs;
    db.prepare(`
      UPDATE scans
      SET finished_at = datetime('now'),
          duration_ms = ?,
          files_total = ?, files_parsed = ?,
          files_pending_lang = ?, files_opaque = ?,
          files_skipped = ?, files_errored = ?
      WHERE id = ?
    `).run(durationMs,
           summary.files_total, summary.files_parsed,
           summary.files_pending_lang, summary.files_opaque,
           summary.files_skipped, summary.files_errored, scanId);

    db.prepare("UPDATE projects SET last_scan_at = datetime('now') WHERE id = ?")
      .run(projectId);

    return {
      ok: true,
      project_id: projectId,
      project_name: projectName,
      ...(nameNote ? { name_note: nameNote } : {}),
      root_path: rootPath,
      duration_ms: durationMs,
      ...summary,
    };

  } catch (err) {
    db.prepare(
      "UPDATE scans SET finished_at = datetime('now'), error_message = ? WHERE id = ?"
    ).run(err.message, scanId);
    throw err;
  } finally {
    releaseScanLock(userId);
  }
}
// ============================================================================
// LARGE FILE INDEXER
// ============================================================================
// Supported files above LARGE_FILE_BYTES are never loaded whole during a scan:
// readSafe queues them and returns null, so the scan still files their row and
// coordinate but does not parse them. All small files are therefore done first.
// One background worker (server-wide, ONE file at a time, smallest first, only
// while no scan is running) then streams each queued file in windows of about
// WINDOW_LINES lines: parse the window, write its segments to the DB, drop it,
// force a GC, pause, next window. Memory stays at one window. Lines that no
// declaration covers (e.g. the inside of a giant data table) are stored as
// "lines a-b" block segments, so every line of the file ends up in a segment.
// Progress lives in the DB; a restart resumes the queue (a file that was
// mid-way starts again from its first line).
const LARGE_FILE_BYTES = 1024 * 1024;
const WINDOW_LINES = 2000;
const WINDOW_MAX_LINES = 3000;
const WINDOW_PAUSE_MS = 50;
const _indexerRunning = new Set();   // per sandbox (lib/work_pool.js workKey)
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A scan is running in this sandbox (scan locks are keyed "<slot folder>|user"
// in the sandbox, see lockKey); outside the sandbox: any scan.
const _scanRunningHere = () => {
  const slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir;
  if (!slot) return _activeScans.size > 0;
  for (const k of _activeScans.keys()) if (String(k).startsWith(`${slot}|`)) return true;
  return false;
};

function ensureLargeQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS large_index_queue (
    abs_path   TEXT PRIMARY KEY,
    byte_size  INTEGER NOT NULL,
    status     TEXT NOT NULL DEFAULT 'queued',
    step       INTEGER NOT NULL DEFAULT 0,
    steps      INTEGER,
    error      TEXT,
    queued_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}

function enqueueLargeFile(absPath, byteSize) {
  try {
    const db = getDb();
    ensureLargeQueue(db);
    db.prepare(`INSERT INTO large_index_queue (abs_path, byte_size, status, step, steps, error)
                VALUES (?, ?, 'queued', 0, NULL, NULL)
                ON CONFLICT(abs_path) DO UPDATE SET byte_size = excluded.byte_size, status = 'queued',
                  step = 0, steps = NULL, error = NULL, updated_at = datetime('now')`)
      .run(absPath, byteSize);
  } catch (e) {
    console.error(`[large-index] enqueue failed for ${absPath}: ${e.message}`);
  }
  setTimeout(() => { drainLargeQueue().catch((e) => console.error(`[large-index] ${e.message}`)); }, 1000).unref();
}

// Status for read_file: null when the file can be opened normally, otherwise
// { status, message } saying it is queued, being indexed, or failed to index.
export function largeFileStatus(absPath) {
  try {
    const db = getDb();
    ensureLargeQueue(db);
    const row = db.prepare('SELECT abs_path, byte_size, status, step, steps, error FROM large_index_queue WHERE abs_path = ?').get(absPath);
    if (!row || row.status === 'done') return null;
    const mb = (row.byte_size / 1048576).toFixed(1);
    if (row.status === 'indexing') {
      const of = row.steps ? ` of about ${row.steps}` : '';
      return { status: 'indexing', message: `This file (${mb} MB) is being indexed in steps (step ${row.step}${of}). Large files are indexed one at a time to keep memory low; try again later.` };
    }
    if (row.status === 'error') {
      return { status: 'index_error', message: `This file (${mb} MB) could not be indexed: ${row.error}. It is not opened, to protect the server's memory.` };
    }
    const ahead = db.prepare(`SELECT COUNT(*) AS n FROM large_index_queue
      WHERE status = 'indexing' OR (status = 'queued' AND (byte_size < ? OR (byte_size = ? AND abs_path < ?)))`)
      .get(row.byte_size, row.byte_size, row.abs_path).n;
    return { status: 'queued', message: `This file (${mb} MB) is queued for indexing (position ${ahead + 1}). Large files are indexed one at a time, after all small files; try again later.` };
  } catch {
    return null;
  }
}

async function drainLargeQueue() {
  // One indexer per sandbox; indexing a large file takes a permit from the
  // shared pool (lib/work_pool.js), the same one validation uses, so a sandbox
  // never runs two heavy jobs at once and the server never more than the pool.
  const { withWorker, workKey } = await import('./work_pool.js');
  const key = workKey();
  if (_indexerRunning.has(key)) return;
  _indexerRunning.add(key);
  // Sandbox: tell the watchdog this slot has work running (also while the
  // indexer waits for the validation queue), so it is not expired as idle.
  const busySlot = globalThis.__sandboxCtx?.getStore?.()?.slotDir || null;
  globalThis.__sandboxBusy?.begin(busySlot);
  // The validation queue (lives in read_file.js, loaded lazily to avoid a
  // circular import) validates this sandbox's small files first; each large
  // file is indexed only while that queue is idle, and validated right after.
  const validator = async () => { try { return await import('../read_file.js'); } catch { return null; } };
  try {
    const db = getDb();
    ensureLargeQueue(db);
    await _sleep(3000);   // let a just-finished scan start its validation first
    for (;;) {
      if (_scanRunningHere()) { await _sleep(2000); continue; }
      const v = await validator();
      if (v && typeof v.isValidationRunning === 'function' && v.isValidationRunning(key)) { await _sleep(2000); continue; }
      const job = db.prepare("SELECT abs_path, byte_size FROM large_index_queue WHERE status = 'queued' ORDER BY byte_size, abs_path LIMIT 1").get();
      if (!job) break;
      try {
        await withWorker(key, () => indexLargeFile(db, job.abs_path, job.byte_size));
        db.prepare("UPDATE large_index_queue SET status = 'done', updated_at = datetime('now') WHERE abs_path = ?").run(job.abs_path);
        if (v && typeof v.runValidationQueue === 'function') await v.runValidationQueue();   // validate it now
      } catch (e) {
        if (e && e.requeued) continue;   // a rescan re-queued it mid-way: pick it up again later
        console.error(`[large-index] ${job.abs_path}: ${e.message}`);
        db.prepare("UPDATE large_index_queue SET status = 'error', error = ?, updated_at = datetime('now') WHERE abs_path = ?").run(String(e.message || e), job.abs_path);
      }
    }
  } finally {
    globalThis.__sandboxBusy?.end(busySlot);
    _indexerRunning.delete(key);
  }
}

async function indexLargeFile(db, absPath, byteSize) {
  const fileRow = db.prepare('SELECT id, project_id, address FROM files WHERE abs_path = ?').get(absPath);
  if (!fileRow) throw new Error('the file is not registered in any project (rescan the project)');
  if (!fs.existsSync(absPath)) throw new Error('the file no longer exists');
  const det = detectLanguage(absPath);
  const parser = det && det.kind === 'supported' ? await getParser(det.language, det.parserFile) : null;
  if (!parser) throw new Error(`no parser available for ${det?.language || 'this file type'}`);
  const shared = SHARED_PARSERS[det.language];
  const { createInterface } = await import('node:readline');

  const setStep = db.prepare("UPDATE large_index_queue SET step = ?, steps = ?, updated_at = datetime('now') WHERE abs_path = ?");
  const getQStatus = db.prepare('SELECT status FROM large_index_queue WHERE abs_path = ?');
  db.prepare("UPDATE large_index_queue SET status = 'indexing', step = 0, steps = NULL, error = NULL, updated_at = datetime('now') WHERE abs_path = ?").run(absPath);

  // Rebuild this file's structure from scratch.
  db.prepare('DELETE FROM modules WHERE file_id = ?').run(fileRow.id);
  db.prepare('DELETE FROM imports WHERE file_id = ?').run(fileRow.id);
  db.prepare("UPDATE files SET parse_status = 'pending' WHERE id = ?").run(fileRow.id);

  const insertModule = db.prepare('INSERT INTO modules (file_id, address, name, kind, line_start, line_end) VALUES (?, ?, ?, ?, ?, ?)');
  const insertMethod = db.prepare('INSERT INTO methods (module_id, address, name, kind, line_start, line_end) VALUES (?, ?, ?, ?, ?, ?)');
  const hash = createHash('sha256');
  const imports = [];
  let modCount = 0, lineNo = 0, step = 0, steps = null;

  const addModule = (name, kind, start, end, methods) => {
    modCount += 1;
    const addr = `${fileRow.address}.${modCount}`;
    const mid = insertModule.run(fileRow.id, addr, name, kind, start, end).lastInsertRowid;
    (methods || []).forEach((m, i) => insertMethod.run(mid, `${addr}.${i + 1}`, m.name, m.kind, m.line_start, m.line_end));
  };

  const flush = async (lines, startLine, bytes) => {
    if (!lines.length) return;
    // A scan holds the memory budget: wait until it has finished.
    while (_scanRunningHere()) await _sleep(1000);
    if (getQStatus.get(absPath)?.status !== 'indexing') { const e = new Error('re-queued'); e.requeued = true; throw e; }
    let text = lines.join('\n');
    const off = startLine - 1;
    let analysis = null;
    try {
      if (shared) { const { rootNode } = await parseTreeAsync(text, det.language, absPath); analysis = shared(rootNode, text); }
      else analysis = parser.parseFile(text);
    } catch { analysis = null; }
    const mods = (analysis && !analysis.parse_error && Array.isArray(analysis.modules) ? analysis.modules : [])
      .filter((m) => Number.isFinite(m.line_start))
      .sort((a, b) => a.line_start - b.line_start);
    // Write declarations in line order; any uncovered non-blank lines between
    // them become a block segment, so nothing in the window is left out.
    const addBlock = (a, b) => {
      if (b < a || !lines.slice(a - 1, b).some((l) => l.trim())) return;
      addModule(`lines ${a + off}-${b + off}`, 'block', a + off, b + off, null);
    };
    let cursor = 1;
    for (const mod of mods) {
      const s = Math.max(mod.line_start, 1), e = Math.max(mod.line_end ?? s, s);
      if (s > cursor) addBlock(cursor, s - 1);
      addModule(mod.name, mod.kind, s + off, e + off,
        (mod.methods || []).map((m) => ({ name: m.name, kind: m.kind, line_start: (m.line_start ?? s) + off, line_end: (m.line_end ?? m.line_start ?? s) + off })));
      cursor = Math.max(cursor, e + 1);
    }
    if (cursor <= lines.length) addBlock(cursor, lines.length);
    for (const imp of (analysis && analysis.imports) || []) {
      imports.push({ import_path: imp.import_path, line: imp.line != null ? imp.line + off : null });
    }
    text = null; analysis = null;
    step += 1;
    if (steps === null) steps = Math.max(1, Math.ceil(byteSize / Math.max(bytes, 1)));
    setStep.run(step, Math.max(steps, step), absPath);
    if (typeof global.gc === 'function') global.gc();
    await _sleep(WINDOW_PAUSE_MS);
  };

  const rl = createInterface({ input: fs.createReadStream(absPath, { encoding: 'utf8' }), crlfDelay: Infinity });
  let buf = [], startLine = 1, bytes = 0;
  try {
    for await (const line of rl) {
      lineNo += 1;
      hash.update(line + '\n');
      buf.push(line);
      bytes += line.length + 1;
      // Cut at a top-level-looking boundary once the window is big enough.
      if (buf.length >= WINDOW_MAX_LINES ||
          (buf.length >= WINDOW_LINES && (/^\s*$/.test(line) || /^[}\])][;,]?\s*$/.test(line)))) {
        await flush(buf, startLine, bytes);
        startLine += buf.length;
        buf = []; bytes = 0;
      }
    }
    await flush(buf, startLine, bytes);
    buf = [];
  } finally {
    rl.close();
  }

  // Imports: same resolution rules as the scan's second pass.
  const root = db.prepare('SELECT root_path FROM projects WHERE id = ?').get(fileRow.project_id)?.root_path || path.dirname(absPath);
  const insertImport = db.prepare('INSERT INTO imports (file_id, import_path, resolved_file_id, is_external, line, edge_kind) VALUES (?, ?, ?, ?, ?, ?)');
  const fileByPath = db.prepare('SELECT id FROM files WHERE abs_path = ? LIMIT 1');
  for (const imp of imports) {
    if (!imp.import_path) continue;
    const looksLocal = imp.import_path.startsWith('.') || imp.import_path.startsWith('/');
    let resolvedId = null;
    try {
      const rp = parser.resolveImport ? parser.resolveImport(imp.import_path, absPath, fs, path, root) : null;
      if (rp) resolvedId = fileByPath.get(rp)?.id ?? null;
    } catch { /* unresolved */ }
    let local = looksLocal || !!resolvedId;
    if (!local && parser.isLocalModule) { try { local = !!parser.isLocalModule(imp.import_path, absPath, fs, path, root); } catch { /* external */ } }
    insertImport.run(fileRow.id, imp.import_path, resolvedId, local ? 0 : 1, imp.line ?? null, 'import');
  }

  db.prepare("UPDATE files SET parse_status = 'parsed', line_count = ?, content_hash = ?, parser_version = ? WHERE id = ?")
    .run(lineNo, hash.digest('hex'), PARSER_VERSION, fileRow.id);
  if (typeof global.gc === 'function') global.gc();
}

// On server start: resume whatever was queued, restarting any file that was
// mid-way when the server stopped. Never inside a validation child process
// (validate_child.js loads this module only to run the checks of one file).
// Sandbox: every slot has its own DB, wiped when the server restarts, so there is
// nothing to resume at start, and outside a request there is no slot DB to open
// (getDb refuses on purpose). A slot's queue is drained from within that slot's
// request when a file is queued (enqueueLargeFile). So the resume runs only with a
// slot context (the module was first loaded inside a request) or outside the sandbox.
if (!process.env.VALIDATE_CHILD) {
  const sandboxNoSlot = !!globalThis.__sandboxCtx && !globalThis.__sandboxCtx.getStore?.()?.architectDb;
  if (!sandboxNoSlot) {
    setTimeout(() => {
      try {
        const db = getDb();
        ensureLargeQueue(db);
        db.prepare("UPDATE large_index_queue SET status = 'queued', step = 0 WHERE status = 'indexing'").run();
        drainLargeQueue().catch((e) => console.error(`[large-index] ${e.message}`));
      } catch (e) {
        console.error(`[large-index] resume failed: ${e.message}`);
      }
    }, 5000).unref();
  }
}

