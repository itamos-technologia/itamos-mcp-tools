// =============================================================================
// HEADER
// =============================================================================
//
// read_file v3.1 — segment-addressed file editor for MCP, with DB-backed undo,
// segment moves, and comment/uncomment.
//
// THE MODEL:
//   Every byte of a code file belongs to exactly one segment. The skeleton
//   IS the file. Operations address segments by stable internal ID; display
//   shows ordered numbers. Line-based addressing is NOT a primary path.
//
// TOP-LEVEL VERBS:
//   read_file(path)                              -> skeleton (segment list)
//   read_file(path, segment="N")                 -> full text of segment N
//   read_file(path, replace="N", content="...")  -> swap segment N's content
//   read_file(path, delete=["N", "M"])           -> remove segments
//   read_file(path, insert={between:["A","B"], content:"..."})
//                                                 -> insert into the gap
//   read_file(path, move={seg:"N", after:"M"})   -> reorder a segment
//   read_file(path, comment_out="N")             -> wrap segment in #/// markers
//   read_file(path, uncomment="N")               -> strip #/// markers
//   read_file(path, undo="N" | true | "all")     -> revert
//   read_file(path, verify=1|2|3)                -> validate (sets token)
//   read_file(path, diff=true)                   -> show changes vs disk
//   read_file(path, commit=true)                 -> atomic write (REQUIRES
//                                                   a recent verify pass)
//   read_file(path, discard=true)                -> drop buffer
//   read_file(action="status")                   -> list open buffers
//
// COMMIT GATE (per librarian 5166):
//   Commit blocks unless verify has passed against the buffer's CURRENT
//   state hash. Any edit invalidates the verify token. Re-verify after edits.
//
// EDIT SCRATCHPAD:
//   Edits are mirrored to a SQLite DB at .read_file_state/edits.db. The DB
//   holds nothing across commit/discard — it's a parallel record so undo can
//   query (and survive in-process state issues). Wiped on every buffer
//   creation, commit, and discard.
//
// SEE: librarian entries 5163-5177 for the design history.
//
// =============================================================================
// IMPORTS
// =============================================================================

import Parser from 'tree-sitter';
import Python from 'tree-sitter-python';
import JsModule from 'tree-sitter-javascript';
import TsModule from 'tree-sitter-typescript';
import HtmlModule from 'tree-sitter-html';
import CssModule from 'tree-sitter-css/bindings/node/index.js';
import GoModule from 'tree-sitter-go';
import RustModule from 'tree-sitter-rust';
import CModule from 'tree-sitter-c';
import CppModule from 'tree-sitter-cpp';
import JavaModule from 'tree-sitter-java';
import CSharpModule from 'tree-sitter-c-sharp/bindings/node/index.js';
import PhpModule from 'tree-sitter-php';
import RubyModule from 'tree-sitter-ruby';
import BashModule from 'tree-sitter-bash';
import SwiftModule from 'tree-sitter-swift';
import KotlinModule from 'tree-sitter-kotlin';
import { z } from 'zod';
import { promises as fs, readFileSync, existsSync, mkdirSync, appendFileSync } from 'fs';
import { logCost } from '../../mcp_tools/lib/cost_log.js';
import path from 'path';
import { exec, execSync } from 'child_process';
import { promisify } from 'util';
import os from 'os';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import { checkImportsInContent } from './lib/import_check.js';
import { listProjectsView, resolveProjectTarget, projectStructure, resolveCoordinate,
         projectDataFlow, scanForView, needsLetterRescan } from './lib/project_view.js';
import { reindexFile, withBufferFacts } from './lib/scan.js';
import { matchProjectRoot } from './lib/editor/architect-link.js';
import { getProjectInfoForFile, markFileVerified, markFileUnverified, checkAndHandleDrift, checkImportResolution, discoverAndFileByLinks, storeFileContent, getStoredSkeleton, refreshFileModules, updateExternalSpecs } from './lib/editor/architect-link.js';
import { detectExternalRefs, gatherSpecs } from './lib/external_detect.js';
import { tmpBase } from './lib/sandbox_tmp.js';
import { segmentFile as workerSegmentFile } from './lib/segmenter.js';
import { dialectParser, dialectInfo, grammarParser } from './lib/dialect_grammars.js';
import { cHeaderLanguage } from './lib/c_header.js';
import { parseCFamilyAsync } from './lib/macro_mask.js';
import { checkMetal, newMetalErrors, metalCheckAvailable } from './lib/metal_check.js';
import { runAdapters } from './lib/adapters/_dispatcher.js';
import { fileURLToPath as _fileURLToPath } from 'url';

// Architect DB path — derived from this file's location for portability.
// Same convention as architect-link.js.
const _READ_FILE_DIR = path.dirname(_fileURLToPath(import.meta.url));
const _DEFAULT_ARCHITECT_DB = path.join(_READ_FILE_DIR, 'master-architect.db');
function _openArchitectDbReadOnly() {
  const store = globalThis.__sandboxCtx?.getStore?.();
  if (globalThis.__sandboxCtx && !store?.architectDb) throw new Error('sandbox: no request context; refusing to open a shared architect DB');
  const dbPath = store?.architectDb || process.env.MASTER_ARCHITECT_DB || _DEFAULT_ARCHITECT_DB;
  return new Database(dbPath, { readonly: true, fileMustExist: false });
}


const execAsync = promisify(exec);
const JavaScript = JsModule.default || JsModule;
const TypeScript = TsModule.tsx || TsModule.typescript || TsModule.default || TsModule;
const Html = HtmlModule.default || HtmlModule;
const Css    = CssModule.default    || CssModule;
const Go     = GoModule.default     || GoModule;
const Rust   = RustModule.default   || RustModule;
const C      = CModule.default      || CModule;
const Cpp    = CppModule.default    || CppModule;
const Java   = JavaModule.default   || JavaModule;
const CSharp = CSharpModule.default || CSharpModule;
const Php    = (PhpModule.php)      || PhpModule.default || PhpModule;
const Ruby   = RubyModule.default   || RubyModule;
const Bash   = BashModule.default   || BashModule;
const Swift  = SwiftModule.default  || SwiftModule;
const Kotlin = KotlinModule.default || KotlinModule;



// trace: read_file fronts the architect's signal-flow query — the model never
// calls the engine directly. Path in, connections out.
import { getProjectForFile, getConnections } from './lib/query.js';
import { execFile as _execFileCb } from 'child_process';
import * as _fsCF from 'fs';
import * as _pathCF from 'path';
import { promisify as _promisifyCF } from 'util';
import { detectConfigFlavor, checkConfigSyntax } from './lib/config_segmenter.js';
import { validateConfigWithTool } from './lib/config_validators.js';
const _execFileCF = _promisifyCF(_execFileCb);
// =============================================================================
// CONSTANTS
// =============================================================================

const MAX_OPEN_BUFFERS = 10;
const SMALL_FILE_THRESHOLD = 50;        // lines — include full content for tiny files
const SKELETON_TOKEN_THRESHOLD = 3000;  // explosion radius: above this, prompt for a search string instead of dumping all titles

const DB_DIR  = process.env.MCP_DATA_DIR ? path.join(process.env.MCP_DATA_DIR, 'read_file_state') : path.join(process.cwd(), '.read_file_state');
const DB_PATH = path.join(DB_DIR, 'edits.db');

// Section banner regexes (used by detectSectionBanners).
const SECTION_BANNER_SINGLE = /^[\s]*[#/]+[\s═━─=]+([A-Z][A-Z0-9_ /-]{2,})[\s═━─=]+[#/]*\s*$/;
const BANNER_NAME_LINE      = /^[\s]*[#/]+\s+([A-Z][A-Z0-9_ /-]{2,})\s*$/;
const BANNER_RULE_LINE      = /^[\s]*[#/]+[\s═━─=]{5,}[#/]*\s*$/;

const EXT_TO_LANGUAGE = {
  '.py':   'python',
  '.js':   'javascript',
  '.mjs':  'javascript',
  '.cjs':  'javascript',
  '.jsx':  'javascript',
  '.ts':   'typescript',
  '.tsx':  'typescript',
  '.html': 'html',
  '.htm':  'html',
  '.xhtml':'html',
  '.svg':  'html',
  '.vue':  'html',
  '.css':  'css',
  '.scss': 'css',
  '.less': 'css',
  '.txt':  'plaintext',
  '.md':   'markdown',
  '.markdown': 'markdown',
  '.xml':  'xml',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml':  'yaml',
  '.toml': 'toml',
  '.ini':  'ini',
  '.conf': 'ini',
  '.cfg':  'ini',
  '.env':  'env',
  '.log':  'plaintext',
  '.csv':  'plaintext',
  '.rst':  'markdown',
  // Systems
  '.go':   'go',
  '.rs':   'rust',
  '.c':    'c',
  '.h':    'c',
  '.cpp':  'cpp',
  '.hpp':  'cpp',
  '.cc':   'cpp',
  // GPU / Apple (C++-based dialects parsed with the C++ grammar)
  '.metal':'cpp',   // Metal Shading Language (C++14-based)
  '.cu':   'cpp',   // CUDA C/C++
  '.cuh':  'cpp',
  '.hip':  'cpp',   // AMD HIP
  '.m':    'c',     // Objective-C (approximation: C grammar)
  '.mm':   'cpp',   // Objective-C++ (approximation: C++ grammar)
  // JVM / mobile
  '.java': 'java',
  '.cs':   'csharp',
  '.kt':   'kotlin',
  '.kts':  'kotlin',
  '.swift':'swift',
  // Scripting
  '.rb':   'ruby',
  '.php':  'php',
  '.sh':   'shell',
  '.bash': 'shell',
};

// ── Summarizer: titles for untitled text ──
// Any OpenAI-compatible chat endpoint: the Itamos LLM router (:8090, which spreads
// requests over the GPUs by token budget), a single llama-server, or Ollama.
// Set ITAMOS_SUMMARIZER_URL to an empty string to turn titling off.
const SUMMARIZER_URL = (process.env.ITAMOS_SUMMARIZER_URL ?? 'http://127.0.0.1:8090').replace(/\/$/, '');
// Model name to send; llama-server ignores it, Ollama needs one (e.g. gemma3:4b).
const SUMMARIZER_MODEL = process.env.ITAMOS_SUMMARIZER_MODEL || 'summarizer';
const AI_TITLE_MIN_CHARS = 80;

// One short answer from the summarizer, or null if it is off, unreachable or slow
// (the caller then keeps the segment's own first line as its name).
async function summarize(prompt, maxTokens = 50) {
  if (!SUMMARIZER_URL) return null;
  try {
    const res = await fetch(SUMMARIZER_URL + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: SUMMARIZER_MODEL,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokens, temperature: 0.1,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || '';
    return text.trim().split('\n')[0]?.trim().replace(/^["*]+|["*]+$/g, '') || null;
  } catch {
    return null;
  }
}

// opts { filePath, lang }: plain text / markdown with ITAMOS_POINTERS=embed go to lib/text_index.js (title +
// meaning vectors from one embedder call per segment, cached in the architect DB); everything else as before.
async function aiTitleSegments(segments, content, opts = null) {
  // Build files known by name (CMakeLists.txt, lib/registry.js) are code: they keep their first-line names and
  // never go to the embedder or the summarizer, even though their extension says plain text.
  if (opts && opts.filePath) {
    const { knownByName } = await import('./lib/registry.js');
    if (knownByName(opts.filePath)) { for (const seg of segments) delete seg._needsAiTitle; return; }
  }
  const PROMPT_TPL = 'Read the following text and generate a short descriptive title (5-10 words maximum). Output ONLY the title, nothing else.\n\nText:\n{text}\n\nTitle:';
  // ITAMOS_POINTERS=embed: the segment's central sentence from the embedder, no summarizer.
  const { POINTERS_EMBED, embedPointer, imageName } = await import('./lib/embed_pointer.js');
  // A pointer is already ~10 words; words in Greek and other scripts run longer, so it
  // gets more room, and a cut falls on a word boundary rather than mid-word.
  const maxName = POINTERS_EMBED ? 100 : 60;
  const shorten = (t) => {
    if (t.length <= maxName) return t;
    const cut = t.lastIndexOf(' ', maxName - 2);
    return (cut > 0 ? t.slice(0, cut) : t.slice(0, maxName - 2)) + ' …';
  };
  if (opts && opts.lang) {
    const { TEXT_LANGS, indexTextSegments } = await import('./lib/text_index.js');
    if (TEXT_LANGS.has(opts.lang) && await indexTextSegments(segments, content, { ...opts, shorten })) return;
  }
  if (POINTERS_EMBED) {
    // An image-only paragraph is named as an image (`image "alt"`, `image cowsay.png`),
    // whatever its length; its full links show when the segment is opened.
    for (const seg of segments) {
      if (!seg._needsAiTitle) continue;
      const img = imageName(content.slice(seg.startByte, seg.endByte));
      if (img) { seg.name = shorten(img); seg.aiTitled = true; delete seg._needsAiTitle; }
    }
  }
  const needsTitle = segments.filter(s =>
    s._needsAiTitle && (s.endByte - s.startByte) >= AI_TITLE_MIN_CHARS
  );
  if (needsTitle.length === 0) { for (const seg of segments) delete seg._needsAiTitle; return; }
  for (const seg of needsTitle) {
    // The whole paragraph, never cut: the summarizer's context fits it. A text
    // too large for any GPU is refused by the router and keeps its first line.
    const text = content.slice(seg.startByte, seg.endByte);
    const title = POINTERS_EMBED ? await embedPointer(text) : await summarize(PROMPT_TPL.replace('{text}', text));
    if (title && title.length > 2 && title.length < 120) {
      seg.name = shorten(title);
      seg.aiTitled = true;
    }
    delete seg._needsAiTitle;
  }
  for (const seg of segments) delete seg._needsAiTitle;
}


const STRUCTURAL_OPS = new Set(['delete', 'insert', 'move']);

// =============================================================================
// EDIT DATABASE — SQLite scratchpad for in-flight edits
// =============================================================================
//
// Parallel record of every mutation. Wiped on buffer creation/commit/discard.
// Keyed by (file_path, id). Payloads carry inverse-op data as JSON.
//
// Why use it AT ALL when the in-memory editStack works?
//   1. Resilience to in-process glitches (we can rebuild editStack from rows)
//   2. Auditability for debugging
//   3. Future-proofs for multi-process scenarios

const _editDbs = new Map();   // state dir -> edit-history db (one per slot in the sandbox)

function getDb() {
  const store = globalThis.__sandboxCtx?.getStore?.();
  if (globalThis.__sandboxCtx && !store?.stateDir) throw new Error('sandbox: no request context; refusing to open a shared edit history');
  const dir = store?.stateDir || DB_DIR;
  const cached = _editDbs.get(dir);
  if (cached && cached.open) return cached;
  try { mkdirSync(dir, { recursive: true }); } catch {}
  const _db = new Database(path.join(dir, 'edits.db'));
  _db.pragma('journal_mode = WAL');
  _db.exec(`
    CREATE TABLE IF NOT EXISTS edits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_path TEXT NOT NULL,
      ts TEXT NOT NULL,
      op_kind TEXT NOT NULL,
      seg_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_edits_path ON edits(file_path, id);
    CREATE INDEX IF NOT EXISTS idx_edits_path_segid ON edits(file_path, seg_id, id);
  `);
  _editDbs.set(dir, _db);
  return _db;
}

function dbAppendEdit(filePath, opKind, segId, payload) {
  const db = getDb();
  const row = db.prepare(
    'INSERT INTO edits (file_path, ts, op_kind, seg_id, payload_json) VALUES (?, ?, ?, ?, ?)'
  ).run(filePath, new Date().toISOString(), opKind, segId, JSON.stringify(payload));
  return row.lastInsertRowid;
}

function dbWipePath(filePath) {
  const db = getDb();
  db.prepare('DELETE FROM edits WHERE file_path = ?').run(filePath);
}

function dbCountStructuralAfter(filePath, rowId) {
  // Used for LIFO check: any structural op with id > rowId blocks undo of rowId
  // if rowId is itself a structural op.
  const db = getDb();
  const row = db.prepare(`
    SELECT COUNT(*) AS c FROM edits
    WHERE file_path = ? AND id > ? AND op_kind IN ('delete','insert','move')
  `).get(filePath, rowId);
  return row.c;
}

// =============================================================================
// LANGUAGE LOADER
// =============================================================================

const _parsers = new Map();

function detectLanguage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  // .h: C or C++ by its content (lib/c_header.js) — decides gcc -x c vs g++ -x c++ and the grammar
  if (ext === '.h') return cHeaderLanguage(filePath) || 'c';
  // Known extension -> its language. Unknown/extensionless text files (e.g.
  // .sql, .sh, Dockerfile) fall back to 'plaintext', which segmentFile routes
  // through segmentPlainText — full read/edit/verify/commit/undo, just without
  // code-structure parsing. Never returns null, so no "unsupported type" throw.
  return EXT_TO_LANGUAGE[ext] || null;
}

function getParser(language) {
  if (_parsers.has(language)) return _parsers.get(language);
  const p = new Parser();
  if (language === 'python') p.setLanguage(Python);
  else if (language === 'javascript') p.setLanguage(JavaScript);
  else if (language === 'typescript') p.setLanguage(TypeScript);
  else if (language === 'html') p.setLanguage(Html);
  else if (language === 'css')     p.setLanguage(Css);
  else if (language === 'go')      p.setLanguage(Go);
  else if (language === 'rust')    p.setLanguage(Rust);
  else if (language === 'c')       p.setLanguage(C);
  else if (language === 'cpp')     p.setLanguage(Cpp);
  else if (language === 'java')    p.setLanguage(Java);
  else if (language === 'csharp')  p.setLanguage(CSharp);
  else if (language === 'php')     p.setLanguage(Php);
  else if (language === 'ruby')    p.setLanguage(Ruby);
  else if (language === 'shell')   p.setLanguage(Bash);
  else if (language === 'swift')   p.setLanguage(Swift);
  else if (language === 'kotlin')  p.setLanguage(Kotlin);
  else return null;
  _parsers.set(language, p);
  return p;
}

// Per-language line-comment markers for deactivate/activate (comment_out/uncomment).
function commentMarker(language) {
  if (['python', 'ruby', 'shell', 'bash', 'perl', 'r', 'elixir', 'powershell'].includes(language)) return '#';
  if (['javascript', 'typescript', 'tsx', 'c', 'cpp', 'csharp', 'java', 'go', 'rust',
       'swift', 'kotlin', 'scala', 'php', 'dart', 'objc', 'cuda', 'metal'].includes(language)) return '//';
  if (['sql', 'lua', 'haskell'].includes(language)) return '--';
  if (language === 'css') return null; // CSS uses /* */ only, no line comments
  if (language === 'html') return null; // HTML uses <!-- --> only, no line comments
  return null;
}

// =============================================================================
// SEGMENTER
// =============================================================================

let _segId = 0;
function freshId() { return `ins_${String(++_segId).padStart(4, '0')}`; }

function extractName(node) {
  const t = node.type;
  // ── Python / JavaScript / TypeScript ──
  if (t === 'function_definition' || t === 'function_declaration' ||
      t === 'class_definition' || t === 'class_declaration' ||
      t === 'method_definition') {
    const n = node.childForFieldName('name');
    if (n) return n.text;
  }
  if (t === 'lexical_declaration' || t === 'variable_declaration') {
    const decl = node.namedChild(0);
    if (decl) {
      const n = decl.childForFieldName('name');
      if (n) return n.text;
    }
  }
  if (t === 'decorated_definition') {
    for (const c of node.namedChildren) {
      if (c.type === 'function_definition' || c.type === 'class_definition') {
        return extractName(c);
      }
    }
  }
  if (t === 'expression_statement') {
    const expr = node.namedChild(0);
    if (!expr) return '(expr)';
    return extractCallTargetName(expr) || '(expr)';
  }
  if (t === 'import_statement' || t === 'import_from_statement') {
    return '(import)';
  }
  if (t === 'export_statement') {
    const inner = node.namedChild(0);
    if (inner && inner.childForFieldName) {
      const n = inner.childForFieldName('name');
      if (n) return `export ${n.text}`;
      return `export ${inner.type}`;
    }
    return 'export';
  }
  // ── HTML ──
  if (t === 'element' || t === 'self_closing_tag') {
    const startTag = node.children.find(c => c.type === 'start_tag' || c.type === 'self_closing_tag');
    if (startTag) {
      const tagName = startTag.children.find(c => c.type === 'tag_name');
      let name = tagName ? tagName.text : '(element)';
      // Append id and class for identification
      for (const attr of startTag.children) {
        if (attr.type === 'attribute') {
          const attrName = attr.children.find(c => c.type === 'attribute_name');
          const attrVal = attr.children.find(c => c.type === 'quoted_attribute_value' || c.type === 'attribute_value');
          if (attrName && attrVal) {
            const n = attrName.text;
            const v = attrVal.text.replace(/['"]/g, '');
            if (n === 'id') name += '#' + v;
            else if (n === 'class') name += '.' + v.split(/\s+/)[0];
          }
        }
      }
      return name;
    }
  }
  if (t === 'doctype') return '<!DOCTYPE>';
  if (t === 'comment') return '(comment)';
  if (t === 'text') {
    const txt = node.text.trim();
    if (!txt) return '(blank)';
    return txt.length > 40 ? txt.slice(0, 37) + '...' : txt;
  }
  // ── CSS ──
  if (t === 'rule_set') {
    const sel = node.children.find(c => c.type === 'selectors');
    return sel ? sel.text : '(rule)';
  }
  if (t === 'media_statement') {
    // @media (max-width: 768px) { ... }
    const txt = node.text;
    const match = txt.match(/@media\s*([^{]+)/);
    return match ? '@media ' + match[1].trim() : '@media';
  }
  if (t === 'import_statement') return '@import';
  if (t === 'charset_statement') return '@charset';
  if (t === 'keyframes_statement') {
    const nameNode = node.children.find(c => c.type === 'keyframes_name');
    return nameNode ? '@keyframes ' + nameNode.text : '@keyframes';
  }
  if (t === 'at_rule') {
    const txt = node.text.slice(0, 60);
    return txt.includes('{') ? txt.slice(0, txt.indexOf('{')).trim() : txt;
  }
  return `(${t})`;
}

function extractCallTargetName(expr) {
  if (expr.type === 'assignment_expression' || expr.type === 'assignment') {
    const left = expr.childForFieldName('left');
    if (left) return left.text.slice(0, 60);
  }
  if (expr.type === 'call_expression' || expr.type === 'call') {
    const fn = expr.childForFieldName('function') || expr.childForFieldName('callee');
    if (fn) return fn.text.slice(0, 60);
  }
  if (expr.type === 'member_expression' || expr.type === 'attribute') {
    return expr.text.slice(0, 60);
  }
  if (expr.type === 'identifier') return expr.text;
  return null;
}

// =============================================================================
// BUFFER STORE
// =============================================================================

class Buffer {
  constructor(filePath, language, segments, originalContent, readonly = false) {
    this.path = filePath;
    this.language = language;
    this.readonly = readonly;  // v4: read buffer is unwritable; edit buffer is writable
    this.segments = segments;
    this.segmentText = new Map();
    this.originalText = new Map();
    // For parent segments (section_group, class_declaration, etc. that have
    // children), segmentText holds the PREFIX text (from segment start up to
    // first child start) and parentSuffix holds the SUFFIX (from last child
    // end to segment end). Leaf segments have full text in segmentText and
    // are absent from parentSuffix. This split is what makes child edits
    // visible in assembleText output: the parent's slice no longer masks
    // edits made to children's segmentText entries.
    this.parentSuffix = new Map();
    this.originalParentSuffix = new Map();
    this.openedAt = new Date();
    this.verifyToken = null;
    this.editStack = [];
    // READ-BEFORE-WRITE: seg ids whose code has been displayed in THIS buffer
    // state. Destructive ops require their target to be in this set; any
    // buffer change wipes it (see invalidateVerify). You cannot modify code
    // you have not looked at.
    this.readSegs = new Set();

    const recordSeg = (seg) => {
      if (seg.children && seg.children.length > 0) {
        const firstChild = seg.children[0];
        const lastChild = seg.children[seg.children.length - 1];
        const prefix = originalContent.slice(seg.startByte, firstChild.startByte);
        const suffix = originalContent.slice(lastChild.endByte, seg.endByte);
        this.originalText.set(seg.id, prefix);
        this.segmentText.set(seg.id, prefix);
        this.originalParentSuffix.set(seg.id, suffix);
        this.parentSuffix.set(seg.id, suffix);
        for (const child of seg.children) recordSeg(child);
      } else {
        const text = originalContent.slice(seg.startByte, seg.endByte);
        this.originalText.set(seg.id, text);
        this.segmentText.set(seg.id, text);
      }
    };
    for (const seg of segments) recordSeg(seg);
    this.originalFullText = originalContent;
  }

  assembleText() {
    // Recursive concatenation. Round-trip identity holds by construction:
    // for any unedited buffer, assembleText() === originalFullText.
    //
    // Parent segments (section_group, class_declaration, etc.) emit their
    // PREFIX text, then recurse into children, then emit their SUFFIX text.
    // Leaf segments emit their full text. This is why edits to children of
    // section_groups now propagate to disk — previously the parent's slice
    // text masked them.
    const parts = [];
    const emit = (seg) => {
      if (seg.children && seg.children.length > 0) {
        parts.push(this.segmentText.get(seg.id));      // prefix
        for (const child of seg.children) emit(child);
        parts.push(this.parentSuffix.get(seg.id) || ''); // suffix
      } else {
        parts.push(this.segmentText.get(seg.id));
      }
    };
    for (const seg of this.segments) emit(seg);
    return parts.join('');
  }

  isDirty() {
    // Differs from original disk if: segment count changed, or any seg's text differs
    // from original, or a non-original segment is present.
    if (this.segments.length !== [...this.originalText.keys()].filter(id =>
      // Only count IDs that came from the original parse, not inserted ones
      this.originalText.get(id) !== ''
    ).length) {
      // size differs from "original count" — but originalText also contains entries
      // for inserted segments (with value ''), so count carefully
    }
    for (const seg of allSegmentsFlat(this.segments)) {
      const orig = this.originalText.get(seg.id);
      if (orig === undefined) return true;        // segment is brand new (inserted)
      if (this.segmentText.get(seg.id) !== orig) return true;
    }
    // Also dirty if a segment that WAS in the original is no longer in segments (deleted).
    const liveIds = new Set(allSegmentsFlat(this.segments).map(s => s.id));
    for (const [id, origText] of this.originalText) {
      if (origText === '') continue;              // skip inserted-then-removed sentinels
      if (!liveIds.has(id)) return true;          // an original segment is missing
    }
    // Also: ordering. If a segment's index has changed from its original position,
    // we treat that as dirty. We approximate by comparing IDs in order vs the order
    // they appeared in originalText (insertion order is preserved by Map in Node).
    const originalIdOrder = [...this.originalText.entries()]
      .filter(([_, t]) => t !== '')
      .map(([id]) => id);
    const liveOrder = allSegmentsFlat(this.segments)
      .filter(s => this.originalText.get(s.id) !== '' && this.originalText.has(s.id))
      .map(s => s.id);
    if (originalIdOrder.join(',') !== liveOrder.join(',')) return true;
    return false;
  }

  findSegment(address) {
    const s = String(address).trim();
    if (s.startsWith('seg_')) {
      for (const seg of allSegmentsFlat(this.segments)) if (seg.id === s) return seg;
      return null;
    }
    const parts = s.split('.').map(p => parseInt(p, 10));
    if (parts.some(isNaN) || parts.some(n => n < 1)) return null;
    let level = this.segments;
    let cur = null;
    for (const idx of parts) {
      if (!level || idx > level.length) return null;
      cur = level[idx - 1];
      level = cur.children || null;
    }
    return cur;
  }

  invalidateVerify(reason) {
    this.verifyToken = null;
    this._lastInvalidationReason = reason;
    // Buffer changed: every previously-displayed segment view is now stale.
    // Wipe the read set — code must be looked at again before it can be touched.
    this.readSegs.clear();
  }

  // Push an inverse-op entry to the in-memory stack AND persist a row to the DB.
  // entry shape:
  //   { kind: 'replace', segId, prevText }
  //   { kind: 'delete',  segId, position, segment, prevText, prevChildren }
  //   { kind: 'insert',  segId }
  //   { kind: 'move',    segId, prevPosition, neighborBeforeId, neighborAfterId }
  pushUndoEntry(entry) {
    const ts = new Date().toISOString();
    const stackEntry = { ts, ...entry };
    this.editStack.push(stackEntry);

    // Persist a row. For 'delete' entries we serialise the segment object plus
    // the prevChildren Map (Maps don't JSON-serialise as-is).
    let payload;
    if (entry.kind === 'replace') {
      payload = { prevText: entry.prevText };
    } else if (entry.kind === 'delete') {
      payload = {
        position: entry.position,
        segment: entry.segment,
        prevText: entry.prevText,
        prevChildren: entry.prevChildren ? Object.fromEntries(entry.prevChildren) : null,
      };
    } else if (entry.kind === 'insert') {
      payload = {};
    } else if (entry.kind === 'move') {
      payload = {
        prevPosition: entry.prevPosition,
        neighborBeforeId: entry.neighborBeforeId,
        neighborAfterId: entry.neighborAfterId,
        prevOrder: entry.prevOrder,
      };
    } else {
      payload = entry;
    }
    const rowId = dbAppendEdit(this.path, entry.kind, entry.segId, payload);
    stackEntry.rowId = rowId;
  }
}

// Move `seg` to insertion index `destIdx` (as computed by opMove against the
// CURRENT array) while keeping whitespace gaps fixed in place: only the code
// elements are reordered between the existing gap slots. Segments don't carry
// their trailing newline (it lives in the following gap), so a plain splice
// glued the moved element onto its new neighbour ("return 3def first():").
function reorderBetweenGaps(list, seg, destIdx) {
  const isGap = (s) => s.kind === 'whitespace' || s.kind === 'gap';
  const elems = list.filter(s => !isGap(s));
  const fromE = elems.indexOf(seg);
  let destE = list.slice(0, destIdx).filter(s => !isGap(s)).length;
  elems.splice(fromE, 1);
  if (destE > fromE) destE -= 1;
  elems.splice(destE, 0, seg);
  let k = 0;
  return list.map(s => (isGap(s) ? s : elems[k++]));
}

// Restore an array's order from a list of ids. Returns false if the set of
// ids no longer matches, so the caller falls back to position-based restore.
function restoreOrder(list, ids) {
  if (ids.length !== list.length) return false;
  const byId = new Map(list.map(s => [s.id, s]));
  if (!ids.every(id => byId.has(id))) return false;
  list.splice(0, list.length, ...ids.map(id => byId.get(id)));
  return true;
}

function allSegmentsFlat(segs) {
  // Recursively flatten the segment tree. Walks through arbitrary nesting
  // depth — section_group > class_declaration > method_definition > ... etc.
  // Pre-order traversal so parents appear before their children, matching
  // the original disk-order of the source.
  const out = [];
  const recurse = (list) => {
    for (const s of list) {
      out.push(s);
      if (s.children && s.children.length > 0) recurse(s.children);
    }
  };
  recurse(segs);
  return out;
}

// Find the parent segment that contains a given child segment.
// Returns { parent, childIndex } or null if seg is top-level or not found.
function findParentOf(segments, targetSeg) {
  function search(list) {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.children) {
        for (let j = 0; j < s.children.length; j++) {
          if (s.children[j] === targetSeg || s.children[j].id === targetSeg.id) {
            return { parent: s, childIndex: j };
          }
        }
        // Recurse into children's children
        const deeper = search(s.children);
        if (deeper) return deeper;
      }
    }
    return null;
  }
  return search(segments);
}


// v4 GLOBAL TWO-BUFFER MODEL.
// Exactly two slots, ever. No Map of per-path buffers (that was how stale
// content accumulated). _pair().read = opt-in, always-fresh, readonly reference /
// clipboard. _pair().edit = the single writable working buffer; to edit another
// target it must commit/discard first.
// One read/edit buffer pair per sandbox slot (keyed by the request context's
// slot dir); outside the sandbox there is a single pair, exactly as before.
const _bufferPairs = new Map();
function _pair() {
  const key = globalThis.__sandboxCtx?.getStore?.()?.slotDir || '';
  let p = _bufferPairs.get(key);
  if (!p) { p = { read: null, edit: null }; _bufferPairs.set(key, p); }
  return p;
}

// Stable segment IDs. The segmenter numbers segments from one global counter
// (freshId), and every read re-segments the file from disk, so the same,
// unchanged segment got a new id on every read (seg_40253 listed, seg_40713
// returned). Here each id is derived from what the segment IS: file path,
// parent id, kind, name and its first line of code, plus an occurrence counter
// for exact duplicates among siblings. Re-reading an unchanged file gives the
// same ids; editing one segment changes only that segment's id (if its first
// line changed) and never renumbers the others.
function stabilizeSegmentIds(segments, filePath, content) {
  const walk = (list, parentId) => {
    if (!Array.isArray(list)) return;
    const seen = new Map();
    for (const seg of list) {
      if (!seg || typeof seg !== 'object') continue;
      let first = '';
      if (typeof seg.startByte === 'number' && typeof seg.endByte === 'number') {
        const head = content.slice(seg.startByte, Math.min(seg.endByte, seg.startByte + 240));
        first = head.split('\n', 1)[0].trim();
      }
      const base = `${parentId}\u0000${seg.kind || ''}\u0000${seg.name || ''}\u0000${first}`;
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      seg.id = 'seg_' + crypto.createHash('sha1').update(`${filePath}\u0000${base}\u0000${n}`).digest('hex').slice(0, 10);
      walk(seg.children, seg.id);
    }
  };
  walk(segments, 'root');
  return segments;
}

async function loadFresh(filePath, readonly) {
  // A large file that is queued, being indexed, or failed to index is never
  // loaded: report its status instead (see LARGE FILE INDEXER in lib/scan.js).
  // The error carries no stack: it is a status message for the caller, not a fault.
  const { largeFileStatus } = await import('./lib/scan.js');
  const largeStatus = largeFileStatus(path.resolve(filePath));
  if (largeStatus) {
    const statusErr = new Error(largeStatus.message);
    statusErr.stack = '';
    throw statusErr;
  }
  let lang = detectLanguage(filePath);
  let content = null;
  if (!lang) {
    // Config files often have no extension, or one not in the table:
    // sites-enabled/x, sshd_config, fstab, sudoers, Dockerfile, *.service ...
    // Accept them when the config segmenter recognises the file.
    content = await fs.readFile(filePath, 'utf8');
    if (detectConfigFlavor(filePath, content, 'plaintext')) lang = 'plaintext';
  }
  if (!lang) {
    throw new Error(`Unsupported file type: ${path.extname(filePath)}. Supported: ${Object.keys(EXT_TO_LANGUAGE).join(', ')}, plus recognised config files (nginx, systemd units, sshd_config, fstab, sudoers, Dockerfile, ...)`);
  }
  dbWipePath(filePath);
  if (content === null) content = await fs.readFile(filePath, 'utf8');
  const { segments, hasParseErrors } = await workerSegmentFile(filePath, content, lang,
    (segs, text) => aiTitleSegments(segs, text, { filePath: path.resolve(filePath), lang }));
  stabilizeSegmentIds(segments, filePath, content);
  const buf = new Buffer(filePath, lang, segments, content, readonly);
  buf.hasParseErrors = hasParseErrors;
  return buf;
}

// READ buffer: opt-in, always disk-fresh, readonly. Each read replaces the
// prior read view — there is never a second read buffer to go stale.
async function getReadBuffer(filePath) {
  _pair().read = await loadFresh(filePath, true);
  return _pair().read;
}

// EDIT buffer: the single writable working buffer. Disk-truth on open. If an
// edit is in flight on a DIFFERENT file, block until it commits/discards. Same
// file already open for edit -> return it (keep in-flight edits).
async function getEditBuffer(filePath) {
  if (_pair().edit && _pair().edit.path === filePath) return _pair().edit;
  if (_pair().edit && _pair().edit.isDirty()) {
    throw new Error(
      `Single-active-edit: '${_pair().edit.path}' has uncommitted edits. Commit or discard it before editing '${filePath}'. ` +
      `(verify>=2 + commit to save, or discard:true to abandon.)`
    );
  }
  // previous edit buffer (if any) was clean — drop it
  if (_pair().edit) { dbWipePath(_pair().edit.path); }
  _pair().edit = await loadFresh(filePath, false);
  return _pair().edit;
}

// Compat shim: code paths that used to look up "the buffer for this path" now
// resolve against the two slots. Returns the edit buffer if it matches, else
// the read buffer if it matches, else null.
function bufferForPath(filePath) {
  if (_pair().edit && _pair().edit.path === filePath) return _pair().edit;
  if (_pair().read && _pair().read.path === filePath) return _pair().read;
  return null;
}
function clearEditBuffer() {
  if (_pair().edit) { dbWipePath(_pair().edit.path); _pair().edit = null; }
}

// =============================================================================
// VERIFY ENGINE
// =============================================================================

async function writeBufferToTemp(filePath, content) {
  const ext = path.extname(filePath);
  const hash = crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 8);
  const tmpPath = path.join(tmpBase(), `read_file_v3_${hash}${ext}`);   // a sandbox's own slot, or the system temp
  await fs.writeFile(tmpPath, content, 'utf8');
  return tmpPath;
}

// ── C / C++ syntax check in project context ───────────────────────────────
// Checking the edited text alone (g++ -fsyntax-only /tmp/copy) fails on almost
// every real project file: the copy sits in a temp folder, so #include "x.h"
// can't be found, and the project's include paths and defines are missing.
//   1. Reuse the file's real flags from compile_commands.json when the project
//      has one (CMake: -DCMAKE_EXPORT_COMPILE_COMMANDS=ON). Headers borrow a
//      sibling source file's flags.
//   2. Otherwise use the file's own folder plus the project's include/ folders.
//   3. A header that still can't be found means "not fully checked", unless the
//      #include for it is new in this edit; then it's a real error.
// In the public sandbox the compiler runs inside bubblewrap and can only see
// the user's slot, system/ROCm headers and the temp copy: compiler errors quote
// lines from included files, so host files must not be reachable at all.

function _cfSandboxSlot() {
  return globalThis.__sandboxCtx?.getStore?.()?.slotDir || null;
}

function _cfMayClimb(d) {
  const slot = _cfSandboxSlot();
  return !slot || (d !== slot && d.startsWith(slot + '/'));
}

function _cfProjectRoot(fileDir) {
  let d = fileDir;
  for (let i = 0; i < 16; i++) {
    if (_fsCF.existsSync(_pathCF.join(d, '.git'))) return d;
    const up = _pathCF.dirname(d);
    if (up === d || !_cfMayClimb(d)) break;
    d = up;
  }
  return fileDir;
}

function _cfFindCompileCommands(fileDir) {
  let d = fileDir;
  for (let i = 0; i < 16; i++) {
    const cands = [d, _pathCF.join(d, 'build'), _pathCF.join(d, 'build-release'), _pathCF.join(d, 'out')];
    // also build-*/build_* folders (e.g. build-rocm, build_vulkan)
    try {
      for (const e of _fsCF.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory() && /^build[-_]/.test(e.name)) cands.push(_pathCF.join(d, e.name));
      }
    } catch {}
    for (const c of cands) {
      const f = _pathCF.join(c, 'compile_commands.json');
      if (_fsCF.existsSync(f)) return f;
    }
    if (_fsCF.existsSync(_pathCF.join(d, '.git'))) break;
    const up = _pathCF.dirname(d);
    if (up === d || !_cfMayClimb(d)) break;
    d = up;
  }
  return null;
}

function _cfSplitCmd(cmd) {
  return (String(cmd).match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => t.replace(/^["']|["']$/g, ''));
}

function _cfFlagsFromDb(ccPath, filePath) {
  let db;
  try { db = JSON.parse(_fsCF.readFileSync(ccPath, 'utf8')); } catch { return null; }
  if (!Array.isArray(db) || !db.length) return null;
  const abs = (e) => _pathCF.resolve(e.directory || '', e.file || '');
  const entry = db.find((e) => abs(e) === filePath)
    || db.find((e) => _pathCF.dirname(abs(e)) === _pathCF.dirname(filePath))
    || db[0];
  const args = entry.arguments || _cfSplitCmd(entry.command);
  const dir = entry.directory || _pathCF.dirname(filePath);
  const pathFlags = ['-I', '-isystem', '-iquote', '-include'];
  const out = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if ([...pathFlags, '-D', '-U'].includes(a)) {
      const v = args[++i];
      if (v === undefined) break;
      out.push(a, pathFlags.includes(a) && !_pathCF.isAbsolute(v) ? _pathCF.resolve(dir, v) : v);
      continue;
    }
    const m = a.match(/^(-I|-isystem|-iquote)(.+)$/);
    if (m) { out.push(m[1], _pathCF.isAbsolute(m[2]) ? m[2] : _pathCF.resolve(dir, m[2])); continue; }
    if (/^-[DU]./.test(a) || /^-std=/.test(a)) out.push(a);
  }
  return out;
}

function _cfGuessIncludes(root) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || found.length >= 24) return;
    let ents;
    try { ents = _fsCF.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || ['node_modules', 'build', 'out'].includes(e.name)) continue;
      const p = _pathCF.join(dir, e.name);
      if (e.name === 'include') found.push(p);
      walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

async function checkCFamilyInContext(filePath, tmp, content, language) {
  const fileDir = _pathCF.dirname(filePath);
  const compiler = language === 'c' ? 'gcc' : 'g++';
  let flags, how;
  const cc = _cfFindCompileCommands(fileDir);
  const dbFlags = cc ? _cfFlagsFromDb(cc, filePath) : null;
  if (dbFlags && dbFlags.length) {
    flags = dbFlags; how = 'flags from compile_commands.json';
  } else {
    const root = _cfProjectRoot(fileDir);
    const incs = _cfGuessIncludes(root);
    flags = ['-I', root, ...incs.flatMap((d) => ['-I', d])];
    how = `no compile_commands.json; ${incs.length} include folder(s) found`;
  }
  const ccArgs = ['-fsyntax-only', '-x', language === 'c' ? 'c' : 'c++', '-iquote', fileDir, ...flags, tmp];
  const slot = _cfSandboxSlot();
  const [bin, args] = slot
    ? ['bwrap', ['--unshare-all', '--die-with-parent', '--new-session',
        '--ro-bind', '/usr', '/usr', '--ro-bind-try', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
        '--ro-bind-try', '/bin', '/bin', '--ro-bind-try', '/etc/alternatives', '/etc/alternatives',
        '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--ro-bind-try', '/opt/rocm', '/opt/rocm',
        '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
        '--ro-bind', slot, slot, '--ro-bind', tmp, tmp, compiler, ...ccArgs]]
    : [compiler, ccArgs];
  try {
    await _execFileCF(bin, args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    return { ok: true, messages: ['L1 tree-sitter: OK', `L1 ${compiler} -fsyntax-only: OK (${how})`] };
  } catch (e) {
    const raw = `${e.stderr || ''}${e.stdout || ''}` || String(e.message || e);
    const text = raw.split(tmp).join(filePath).trim();
    const missing = text.match(/fatal error: ([^:\n]+): No such file or directory/);
    if (missing) {
      const hdr = missing[1].trim();
      let original = '';
      try { original = _fsCF.readFileSync(filePath, 'utf8'); } catch {}
      const incLines = (s) => s.split('\n').filter((l) => /^\s*#\s*include\b/.test(l) && l.includes(hdr));
      const addedByEdit = incLines(content).length > 0 && incLines(original).length === 0;
      if (!addedByEdit) {
        return { ok: true, partial: true, messages: ['L1 tree-sitter: OK',
          `L1 ${compiler}: not fully checked, header "${hdr}" not found (${how}). For a full check, generate compile_commands.json (CMake: -DCMAKE_EXPORT_COMPILE_COMMANDS=ON).`] };
      }
    }
    // Baseline: errors the file already had before this change (e.g. -D defines that only the build
    // system passes, like GGML_VERSION) must not block an edit. Check the file on disk the same way
    // and reject only on error messages it did not have (matched by message text, line numbers
    // ignored; new lines written in the file's own style repeat its existing messages, so
    // occurrences are not counted).
    const errSet = (s) => {
      const m = new Set();
      for (const l of s.split('\n')) {
        const x = l.match(/\berror: (.*)$/);
        if (x) m.add(x[1].trim());
      }
      return m;
    };
    let baseText = null;
    if (_fsCF.existsSync(filePath)) {
      try {
        await _execFileCF(bin, args.slice(0, -1).concat([filePath]), { timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
        baseText = '';
      } catch (e2) {
        baseText = `${e2.stderr || ''}${e2.stdout || ''}`;
      }
    }
    if (baseText) {
      const before = errSet(baseText);
      const after  = errSet(text);
      const fresh  = [...after].filter((k) => !before.has(k));
      if (before.size && !fresh.length) {
        return { ok: true, partial: true, messages: ['L1 tree-sitter: OK',
          `L1 ${compiler}: no new errors; ${before.size} kind(s) of error were already in the file before this change (${how}). For a full check, generate compile_commands.json (CMake: -DCMAKE_EXPORT_COMPILE_COMMANDS=ON).`] };
      }
      if (fresh.length) {
        return { ok: false, messages: ['L1 tree-sitter: OK',
          `L1 ${compiler}: new error(s) from this change:\n  ${fresh.slice(0, 10).join('\n  ')}\n--- full output ---\n${text.slice(0, 600)}`] };
      }
    }
    return { ok: false, messages: ['L1 tree-sitter: OK', `L1 ${compiler}: ${text.slice(0, 800)}`] };
  }
}

// First ERROR / MISSING node, as "at line N: <that line>" so an agent can find it.
function firstParseError(root, content) {
  const isMissing = (n) => (typeof n.isMissing === 'function' ? n.isMissing() : !!n.isMissing);
  const stack = [root];
  while (stack.length) {
    const n = stack.shift();
    if (n.type === 'ERROR' || isMissing(n)) {
      const row = n.startPosition.row;
      const text = (content.split('\n')[row] || '').trim().slice(0, 120);
      return `at line ${row + 1}${isMissing(n) ? ` (missing ${n.type})` : ''}: ${text}`;
    }
    for (let i = 0; i < n.childCount; i++) stack.push(n.child(i));
  }
  return '(location unknown)';
}

async function verifyL1(filePath, content, language) {
  // Config files: real syntax / structure checks (JSON, YAML, TOML parsers;
  // brace, tag and INI structure) instead of "plain text, no check".
  const cfgFlavor = detectConfigFlavor(filePath, content, language);
  if (cfgFlavor) return { level: 1, ...(await checkConfigSyntax(content, cfgFlavor, filePath)) };
  const PLAINTEXT_LANGS = ['plaintext', 'markdown', 'json', 'yaml', 'toml', 'ini', 'env'];
  if (PLAINTEXT_LANGS.includes(language)) {
    // No syntax checking for plain text formats
    return { level: 1, ok: true, messages: ['L1: OK (plain text, no syntax check)'] };
  }
  // GPU / Apple dialects (Metal, CUDA, HIP, Objective-C/C++) are parsed with their own
  // grammars (lib/dialect_grammars.js); g++ cannot compile them. Pass when the edit adds no
  // NEW parse errors compared with the file on disk (macro-heavy real code can carry a few
  // the grammar cannot resolve); skip the compiler.
  const DIALECT_EXTS = ['.metal', '.cu', '.cuh', '.hip', '.m', '.mm'];
  const dExt = path.extname(filePath).toLowerCase();
  if ((DIALECT_EXTS.includes(dExt) || dialectInfo(filePath, content)) && (dialectParser(filePath) || getParser(language))) {
    // the dialect's own grammar (CUDA / Metal / Objective-C, also Objective-C .h headers);
    // C/C++ grammar if it did not load. Macro-aware parse (lib/macro_mask.js), async so
    // discarded trees are freed between re-parses.
    const dInfo = dialectInfo(filePath, content);
    const dp = (dInfo && dialectParser(filePath)) || getParser(language);
    let disk = null;
    try { disk = await fs.readFile(filePath, 'utf8'); } catch {}
    let rNow = await parseCFamilyAsync(dp, content);
    const after = rNow.errorsAfter;
    // Unchanged file (always the case when validating): same text, same count;
    // do not run the whole macro-aware parse a second time.
    let before = null;
    if (disk !== null) {
      if (disk === content) before = after;
      else {
        const keepFirst = after > 0 ? firstParseError(rNow.tree.rootNode, content) : '';
        rNow = null;                                   // release this tree before the disk parse
        before = (await parseCFamilyAsync(dp, disk)).errorsAfter;
        rNow = { firstError: keepFirst };
      }
    }
    const how = dInfo ? `${dExt} via the ${dInfo.label} grammar`
      : `${dExt} via the ${language === 'c' ? 'C' : 'C++'} grammar`;
    if (before !== null && after > before) {
      const where = rNow.firstError !== undefined ? rNow.firstError : firstParseError(rNow.tree.rootNode, content);
      return { level: 1, ok: false, messages: [`L1 tree-sitter (${how}): this edit adds ${after - before} parse error(s) ${where}`] };
    }
    rNow = null;
    const tsMsg = `L1 tree-sitter (${how}): OK, no new parse errors` + (after ? ` (${after} parse warning(s), unchanged)` : '');
    // Metal: clang++ -fsyntax-only against the Metal stand-in library (lib/metal_check.js).
    // Blocks only errors this edit adds compared with the file on disk; a new file must check clean.
    if (dExt === '.metal' && metalCheckAvailable()) {
      const [mAfter, mBefore] = await Promise.all([
        checkMetal(filePath, content),
        disk === null ? null : (disk === content ? 'same' : checkMetal(filePath, disk)),
      ]);
      if (mAfter.available) {
        const base = mBefore === 'same' ? mAfter.errors : (mBefore ? mBefore.errors : []);
        const fresh = newMetalErrors(base, mAfter.errors);
        const fmt = (e) => `${path.basename(e.file)}:${e.line}:${e.col}: ${e.msg}`;
        if (fresh.length) {
          return { level: 1, ok: false, messages: [tsMsg,
            `L1 Metal check (clang + Metal stand-in library): this edit adds ${fresh.length} error(s)`,
            ...fresh.slice(0, 5).map(fmt)] };
        }
        return { level: 1, ok: true, messages: [tsMsg, 'L1 Metal check (clang + Metal stand-in library): OK' +
          (mAfter.errors.length ? ` (${mAfter.errors.length} error(s) already in the file on disk, unchanged)` : '')] };
      }
    }
    return { level: 1, ok: true, messages: [tsMsg + '; no compiler check for this dialect'] };
  }
  // C++: the plus C++ grammar when built (lib/dialect_grammars.js), else the stock one
  const parser = ((language === 'c' || language === 'cpp') && grammarParser(filePath, language, content)) || getParser(language);
  let cFamilyNote = null;   // C / C++: parse errors the grammar cannot resolve, already in the file on disk
  if (parser && (language === 'c' || language === 'cpp')) {
    // macro-aware parse (lib/macro_mask.js), async so discarded trees are freed between
    // re-parses; errors that remain and were already in the file on disk do not block:
    // the compiler check below (gcc / g++ in the project's context) decides
    let r = await parseCFamilyAsync(parser, content);
    const errorsNow = r.errorsAfter;
    if (errorsNow) {
      const firstError = firstParseError(r.tree.rootNode, content);
      r = null;                                        // release the tree before any second parse
      let before = null;
      try {
        const disk = await fs.readFile(filePath, 'utf8');
        // Unchanged file (always the case when validating): the same text gives
        // the same count, so do not run the whole macro-aware parse a second time.
        before = disk === content ? errorsNow : (await parseCFamilyAsync(parser, disk)).errorsAfter;
      } catch {}
      if (before === null) {
        return { level: 1, ok: false, messages: [`L1 tree-sitter: parse error ${firstError}`] };
      }
      if (errorsNow > before) {
        // More unresolved nodes than the file on disk. Often the grammar only fails on a macro the
        // new lines use the same way existing lines do (GGML_API, GGML_RESTRICT ...), so the count
        // rises although the code is fine. Let the compiler decide: pass only on a full compiler
        // check with no new errors; a partial check (missing header) still rejects.
        const tmpTs = await writeBufferToTemp(filePath, content);
        let cr;
        try { cr = await checkCFamilyInContext(filePath, tmpTs, content, language); }
        finally { await fs.unlink(tmpTs).catch(() => {}); }
        const tsMsg = `L1 tree-sitter: ${errorsNow - before} more parse warning(s) than the file on disk (first in file ${firstError})`;
        const crMsgs = (cr.messages || []).filter((m) => m !== 'L1 tree-sitter: OK');
        if (cr.ok && !cr.partial) {
          return { level: 1, ok: true, messages: [`${tsMsg}; the compiler check passed`, ...crMsgs] };
        }
        if (cr.ok && cr.partial && /no new errors/.test(crMsgs.join(' '))) {
          return { level: 1, ok: true, partial: true, messages: [`${tsMsg}; the compiler found no new errors`, ...crMsgs] };
        }
        return { level: 1, ok: false, messages: [tsMsg, ...crMsgs] };
      }
      cFamilyNote = `L1 tree-sitter: ${errorsNow} parse warning(s) the grammar cannot resolve, unchanged by this edit`;
    }
    r = null;
  } else if (parser) {
    const tree = parser.parse(content);
    if (tree.rootNode.hasError) {
      return { level: 1, ok: false, messages: [`L1 tree-sitter: parse error ${firstParseError(tree.rootNode, content)}`] };
    }
  }
  const tmp = await writeBufferToTemp(filePath, content);
  try {
    if (language === 'python') {
      try {
        await execAsync(`python3 -m py_compile "${tmp}"`, { timeout: 5000 });
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 py_compile: OK'] };
      } catch (e) {
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 py_compile: ${(e.stderr || e.message).trim()}`] };
      }
    } else if (language === 'javascript') {
      try {
        await execAsync(`node --check "${tmp}"`, { timeout: 10000 });
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 node --check: OK'] };
      } catch (e) {
        const out = (e.stderr || e.stdout || e.message).toString().trim();
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 node --check: ${out.slice(0, 500)}`] };
      }
    } else if (language === 'html') {
      try {
        await execAsync(`npx htmlhint --format compact "${tmp}" 2>&1`, { timeout: 10000 });
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 htmlhint: OK'] };
      } catch (e) {
        const out = (e.stderr || e.stdout || e.message).toString().trim();
        const errorLines = out.split('\n').filter(l => l.includes('error'));
        if (errorLines.length === 0) {
          return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 htmlhint: OK (warnings only)'] };
        }
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 htmlhint: ${out.slice(0, 500)}`] };
      }
    } else if (language === 'css') {
      try {
        await execAsync(`npx stylelint --no-color --config ${_READ_FILE_DIR}/.stylelintrc.json "${tmp}" 2>&1`, { timeout: 10000 });
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 stylelint: OK'] };
      } catch (e) {
        const out = (e.stderr || e.stdout || e.message).toString().trim();
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 stylelint: ${out.slice(0, 500)}`] };
      }
    } else if (language === 'go') {
      try {
        // gofmt reads stdin, writes errors to stderr, always exits 0
        // Capture stderr to detect parse errors
        const { stderr } = await execAsync(`gofmt < "${tmp}"`, { timeout: 10000 });
        const errors = (stderr || '').trim();
        if (errors) {
          return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 gofmt: ${errors.slice(0, 500)}`] };
        }
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 gofmt: OK'] };
      } catch (e) {
        const out = (e.stderr || e.message).toString().trim();
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 gofmt: ${out.slice(0, 500)}`] };
      }
    } else if (language === 'c' || language === 'cpp') {
      // Checked in the context of its project (include paths, defines), not alone.
      const cr = await checkCFamilyInContext(filePath, tmp, content, language);
      if (cFamilyNote && Array.isArray(cr.messages)) {
        cr.messages = [cFamilyNote, ...cr.messages.filter(m => m !== 'L1 tree-sitter: OK')];
      }
      return { level: 1, ...cr };
    } else if (language === 'php') {
      try {
        await execAsync(`php -l "${tmp}" 2>&1`, { timeout: 10000 });
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 php -l: OK'] };
      } catch (e) {
        const out = (e.stderr || e.stdout || e.message).toString().trim();
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 php -l: ${out.slice(0, 500)}`] };
      }
    } else if (language === 'shell') {
      try {
        await execAsync(`bash -n "${tmp}" 2>&1`, { timeout: 5000 });
        return { level: 1, ok: true, messages: ['L1 tree-sitter: OK', 'L1 bash -n: OK'] };
      } catch (e) {
        const out = (e.stderr || e.stdout || e.message).toString().trim();
        return { level: 1, ok: false, messages: ['L1 tree-sitter: OK', `L1 bash -n: ${out.slice(0, 500)}`] };
      }
    }
    return { level: 1, ok: true, messages: [`L1 tree-sitter: OK (no native check for ${language})`] };
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

async function verifyL2(filePath, content, language) {
  const l1 = await verifyL1(filePath, content, language);
  if (!l1.ok) return { ...l1, level: 2 };
  // Config files: run the service's own checker (nginx -t, sshd -t, visudo -c,
  // systemd-analyze verify, ...) on the edited text. A failure blocks the commit.
  const cfgFlavorL2 = detectConfigFlavor(filePath, content, language);
  if (cfgFlavorL2) {
    const v = await validateConfigWithTool(filePath, content, cfgFlavorL2);
    return { level: 2, ok: v.ok, messages: [...l1.messages, ...v.messages] };
  }
  const tmp = await writeBufferToTemp(filePath, content);
  try {
    if (language === 'python') {
      try {
        const r = await execAsync(`python3 -m pyflakes "${tmp}" 2>&1 || true`, { timeout: 10000 });
        const out = (r.stdout || '').trim();
        const messages = [...l1.messages];
        if (out) messages.push(`L2 pyflakes:\n${out}`);
        else messages.push('L2 pyflakes: OK');
        return { level: 2, ok: true, messages };
      } catch (e) {
        return { level: 2, ok: l1.ok, messages: [...l1.messages, `L2 pyflakes error: ${e.message}`] };
      }
    }
    if (language === 'html') {
      try {
        const r = await execAsync(`npx htmlhint --format json "${tmp}" 2>&1 || true`, { timeout: 10000 });
        const out = (r.stdout || '').trim();
        const messages = [...l1.messages];
        try {
          const results = JSON.parse(out);
          const errors = results.filter(r => r.messages && r.messages.length > 0);
          if (errors.length === 0) {
            messages.push('L2 htmlhint: OK');
          } else {
            const issues = errors.flatMap(r => r.messages);
            const errorCount = issues.filter(m => m.type === 'error').length;
            const warnCount = issues.filter(m => m.type === 'warning').length;
            const summary = issues.slice(0, 5).map(m => `  L${m.line}:${m.col} ${m.type}: ${m.message} (${m.rule.id})`).join('\n');
            messages.push(`L2 htmlhint: ${errorCount} errors, ${warnCount} warnings\n${summary}`);
          }
        } catch {
          if (out) messages.push(`L2 htmlhint: ${out.slice(0, 300)}`);
          else messages.push('L2 htmlhint: OK');
        }
        return { level: 2, ok: true, messages };
      } catch (e) {
        return { level: 2, ok: l1.ok, messages: [...l1.messages, `L2 htmlhint error: ${e.message}`] };
      }
    }
    if (language === 'css') {
      try {
        const r = await execAsync(`npx stylelint --no-color --config ${_READ_FILE_DIR}/.stylelintrc.json --formatter json "${tmp}" 2>&1 || true`, { timeout: 10000 });
        const out = (r.stdout || '').trim();
        const messages = [...l1.messages];
        try {
          const results = JSON.parse(out);
          const warnings = results.flatMap(r => r.warnings || []);
          if (warnings.length === 0) {
            messages.push('L2 stylelint: OK');
          } else {
            const errorCount = warnings.filter(w => w.severity === 'error').length;
            const warnCount = warnings.filter(w => w.severity === 'warning').length;
            const summary = warnings.slice(0, 5).map(w => `  L${w.line}:${w.column} ${w.severity}: ${w.text}`).join('\n');
            messages.push(`L2 stylelint: ${errorCount} errors, ${warnCount} warnings\n${summary}`);
          }
        } catch {
          if (out) messages.push(`L2 stylelint: ${out.slice(0, 300)}`);
          else messages.push('L2 stylelint: OK');
        }
        return { level: 2, ok: true, messages };
      } catch (e) {
        return { level: 2, ok: l1.ok, messages: [...l1.messages, `L2 stylelint error: ${e.message}`] };
      }
    }
    return { level: 2, ok: true, messages: [...l1.messages, `L2 (no linter configured for ${language})`] };
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

async function verifyL3(filePath, content, language) {
  const l2 = await verifyL2(filePath, content, language);
  if (!l2.ok) {
    return { ...l2, level: 3 };
  }

  // L3 = L1 + L2 + import resolution check via architect.
  // Confirms every local import resolves to a known project file.
  // External imports (npm/pip/stdlib) are ignored — we can't verify those
  // without installing/checking the package.
  //
  // L3 does NOT gate the commit-to-disk path — the file can still be
  // committed at L1 or L2. L3 specifically gates whether the file gets
  // marked 'verified' in architect. A file with broken imports lands
  // on disk (because the developer is mid-edit) but stays 'unverified'
  // until the imports are fixed and L3 passes.
  let importCheck;
  try {
    importCheck = await checkImportsInContent(filePath, content,
      matchProjectRoot(path.resolve(filePath))?.root_path || null);
  } catch (err) {
    return {
      level: 3,
      ok: false,
      messages: [...l2.messages, `L3 import resolution: error running check (${err.message})`],
    };
  }

  // Imports and databases are BOTH always checked: a broken import must never
  // hide a broken query, and the other way round.
  let importOk = true;
  const importMessages = [...l2.messages];
  if (!importCheck.ok) {
    importOk = false;
    const unresolvedList = importCheck.unresolved
      .map(u => `'${u.import_path}'${u.line ? ` (line ${u.line})` : ''}${u.reason ? ` — ${u.reason}` : ''}`)
      .join(', ');
    importMessages.push(`L3 import resolution: ${importCheck.unresolved.length} import(s) lead nowhere: ${unresolvedList}`);
  } else if (importCheck.note && importCheck.checked === 0) {
    importMessages.push(`L3 import resolution: ${importCheck.note}`);
  } else {
    importMessages.push(`L3 import resolution: all ${importCheck.checked} local import(s) resolve correctly (${importCheck.external_imports} external skipped)`);
  }

  // ─── L3 SQL check (schema-only, never reads data) ────────────────────
  // Validates SQL queries against live DB schemas via prepare(). Schema
  // mismatches, missing tables/columns, syntax errors all surface here.
  // L3 adapter dispatch: ask all relevant adapters to verify their bits
  // (SQL queries, LMDB sub-DB refs, Postgres queries, etc.). Each adapter
  // is a self-contained module under lib/adapters/<type>/. The dispatcher
  // discovers them by convention and lazy-loads only what's needed.
  // The adapters read the queries IN THIS CONTENT, not the last scan's index:
  // withBufferFacts substitutes this file's facts inside a rolled-back
  // transaction on a separate connection.
  let adapterResults;
  try {
    adapterResults = await withBufferFacts(filePath, content, (conn) => runAdapters(path.resolve(filePath), conn));
  } catch (err) {
    return {
      level: 3,
      ok: false,
      messages: [...importMessages, `L3 adapter dispatch: error running adapters (${err.message})`],
    };
  }

  // No DB references found — file passes L3 cleanly
  const messages = [...importMessages];
  if (adapterResults.by_adapter.size === 0) {
    messages.push(`L3 DB check: ${adapterResults.summary}`);
    return { level: 3, ok: importOk, messages };
  }

  // Each adapter's result is the standard { ok, checked, failures,
  // diagnostics, note? } shape. Format uniformly.
  let allOk = true;
  for (const [adapterType, result] of adapterResults.by_adapter) {
    const tag = `L3 ${adapterType.toUpperCase()} check`;

    if (result.note && result.checked === 0) {
      messages.push(`${tag}: ${result.note}`);
      continue;
    }
    if (result.checked === 0) {
      messages.push(`${tag}: ${result.note || 'nothing to verify'}`);
      continue;
    }
    if (!result.ok) {
      allOk = false;
      messages.push(`${tag}: ${result.failures.length} of ${result.checked} failed verification:`);
      for (const f of result.failures) {
        const dbInfo = f.db ? ` [${f.db}]` : (f.env ? ` [${f.env}]` : '');
        const lineInfo = f.line ? `line ${f.line}` : 'unlocated';
        const methodInfo = f.method ? ` (${f.method})` : '';
        messages.push(`  ${lineInfo}${methodInfo}${dbInfo}: ${f.error}`);
        if (f.sql_preview) messages.push(`    SQL: ${f.sql_preview}`);
        if (f.name) messages.push(`    sub-DB name: '${f.name}'`);
      }
      continue;
    }

    // Adapter passed — surface diagnostics in a uniform way
    messages.push(`${tag}: all ${result.checked} valid against live schema`);
    if (result.diagnostics) {
      for (const diag of result.diagnostics) {
        // Each adapter's diagnostics shape varies slightly; surface what's there.
        const target = diag.db || diag.env || '(no target name)';
        const targetPath = diag.path || diag.uri || '';
        const tableCount = diag.tables_in_db?.length;
        const subDbList = diag.sub_dbs_in_env;
        let header = `  ${target}`;
        if (targetPath) header += ` (${targetPath})`;
        if (tableCount !== undefined) header += ` — ${tableCount} tables`;
        if (subDbList) header += ` — sub-DBs: ${subDbList.length > 0 ? subDbList.join(', ') : '(none — single-namespace env)'}`;
        messages.push(header);
        const items = diag.queries || diag.refs || [];
        for (const item of items) {
          const lineInfo = item.line ? `line ${item.line}` : '';
          const methodInfo = item.method ? ` (${item.method})` : '';
          if (item.tables_touched && item.tables_touched.length > 0) {
            const rowsNote = item.estimated_rows > 0 ? ` ~${item.estimated_rows.toLocaleString()} est. rows` : '';
            messages.push(`    ${lineInfo}${methodInfo}: tables=[${item.tables_touched.join(', ')}]${rowsNote}`);
          } else if (item.name) {
            messages.push(`    ${lineInfo}: '${item.name}' ✓`);
          } else {
            messages.push(`    ${lineInfo}${methodInfo}: ✓`);
          }
        }
      }
    }
  }

  return { level: 3, ok: allOk && importOk, messages };
}

function bufferStateHash(buffer) {
  const h = crypto.createHash('sha256');
  h.update(buffer.assembleText());
  for (const seg of allSegmentsFlat(buffer.segments)) h.update(seg.id);
  return h.digest('hex');
}

// =============================================================================
// OPERATIONS
// =============================================================================

// ── Compact skeleton: one line per segment ──────────────────────────────────
// "<address>  <kind> <name>  (<from>-<to>)". Containers (classes, groups, objects
// holding functions) list their members; other bodies collapse to "[N parts]",
// still readable by address. Runs of imports collapse into one range line.
// Whitespace/gaps are not listed (their numbers are skipped).
const SEG_HIDDEN = new Set(['whitespace', 'gap']);
const SEG_DEF = /(function|method|class|interface|struct|impl|trait|enum|module|namespace|section_group|decorated|constructor)/;
function segLabel(s) {
  const kind = String(s.kind || 'segment')
    .replace(/_(definition|declaration|statement|item|specifier)$/, '').replace(/_/g, ' ');
  const nm = s.name && !/^\(.*\)$/.test(s.name) && s.name !== '<gap>' ? s.name : '';
  return nm ? `${kind} ${nm}` : kind;
}
function hasDefChildren(s) {
  return (s.children || []).some(c => SEG_DEF.test(c.kind || ''));
}
function compactSkeleton(segments, prefix = '') {
  const out = [];
  let run = null;   // consecutive imports at this level
  const flush = () => {
    if (!run) return;
    out.push(run.count === 1
      ? `${run.first}  ${run.label}  (${run.from}-${run.to})`
      : `${run.first}–${run.last}  ${run.count} imports  (lines ${run.from}-${run.to})`);
    run = null;
  };
  segments.forEach((s, i) => {
    const addr = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
    if (SEG_HIDDEN.has(s.kind)) return;
    if (/import|use_declaration|preproc_include|require/.test(s.kind || '')) {
      if (!run) run = { first: addr, last: addr, count: 0, label: segLabel(s), from: s.startLine, to: s.endLine };
      run.last = addr; run.count += 1; run.to = s.endLine;
      return;
    }
    flush();
    const kids = (s.children || []).filter(c => !SEG_HIDDEN.has(c.kind));
    const expand = kids.length > 0 && hasDefChildren(s);
    out.push(`${addr}  ${segLabel(s)}  (${s.startLine}-${s.endLine})${kids.length && !expand ? `  [${kids.length} part${kids.length === 1 ? '' : 's'}]` : ''}`);
    if (expand) out.push(...compactSkeleton(s.children, addr));
  });
  flush();
  return out;
}

function segmentToSummary(seg) {
  const HIDDEN_KINDS = new Set(['whitespace', 'gap']);
  let children;
  if (seg.children) {
    // Keep gap/whitespace children VISIBLE as minimal "<gap>" markers (showing
    // position + line range) so the structure between elements is explicit and
    // you don't have to infer it from skipped numbers. Gaps remain
    // non-addressable for editing/moving (enforced in the mutating ops).
    children = seg.children.map((c, i) => {
      if (HIDDEN_KINDS.has(c.kind)) {
        return { n: i + 1, kind: c.kind, name: '<gap>', lines: `${c.startLine}-${c.endLine}`, editable: false };
      }
      return { n: i + 1, ...segmentToSummary(c) };
    });
  }
  return {
    id: seg.id, kind: seg.kind, name: seg.name,
    lines: `${seg.startLine}-${seg.endLine}`,
    bytes: seg.endByte - seg.startByte,
    children,
  };
}

async function opSkeleton(buffer, { noLog = false, search = null, fullSkeleton = false } = {}) {
  const total = buffer.assembleText();
  const HIDDEN_KINDS = new Set(['whitespace', 'gap']);
  // Build the full segment list with TRUE position numbers, then filter.
  // Skipped numbers in the displayed list signal hidden whitespace/gap content.
  // Use segment="N" to read whatever is at any number (including hidden ones).
  const visibleSegments = buffer.segments
    .map((s, i) => ({ n: i + 1, ...segmentToSummary(s) }))
    .filter(s => !HIDDEN_KINDS.has(s.kind));

  // EXPLOSION RADIUS: a huge file's full skeleton can flood context. Estimate
  // the token cost of the full segment list; if it's over threshold and the
  // caller hasn't forced a full skeleton, either run a keyword search over the
  // segment names (returning only matching containers of 10) or return a prompt
  // asking for one. Keyword match is instant and zero-GPU — the segment names
  // already exist from the parse.
  const _compact = compactSkeleton(buffer.segments);
  const _projTokens = Math.ceil(JSON.stringify(_compact).length / 4);
  // search works on any file; the size rule only decides when to ASK for one.
  if (search || (!fullSkeleton && _projTokens > SKELETON_TOKEN_THRESHOLD)) {
    if (search) {
      const q = String(search).toLowerCase();
      // Walk the WHOLE tree tracking the dotted address (1-based index path
      // through segments->children, counting ALL segments incl. whitespace
      // because findSegment indexes the raw arrays). Skip whitespace/gap from
      // the RESULTS (not from the index counting).
      const hits = [];
      const spans = [];   // every visible segment: address, line range, depth
      const walk = (list, prefix, depth) => {
        list.forEach((seg, i) => {
          const addr = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
          const isHidden = HIDDEN_KINDS.has(seg.kind);
          if (!isHidden) {
            const nm = seg.name ? String(seg.name).toLowerCase() : '';
            const kd = seg.kind ? String(seg.kind).toLowerCase() : '';
            if (nm.includes(q) || kd.includes(q)) {
              hits.push(`${addr}  ${segLabel(seg)}  (${seg.startLine}-${seg.endLine})`);
            }
            spans.push({ addr, start: seg.startLine, end: seg.endLine, depth });
          }
          if (seg.children && seg.children.length > 0) walk(seg.children, addr, depth + 1);
        });
      };
      walk(buffer.segments, '', 0);
      // Content search: every code line containing the term, with the address
      // of the deepest segment that holds it — so a model can jump straight to
      // the spot (an error message, a call, a field) instead of reading the
      // file segment by segment.
      const CONTENT_LIMIT = 25;
      const contentHits = [];
      let contentTotal = 0;
      const fileLines = total.split('\n');
      for (let ln = 1; ln <= fileLines.length; ln++) {
        const text = fileLines[ln - 1];
        if (!text.toLowerCase().includes(q)) continue;
        contentTotal++;
        if (contentHits.length >= CONTENT_LIMIT) continue;
        let best = null;
        for (const s of spans) {
          if (s.start <= ln && ln <= s.end && (!best || s.depth > best.depth)) best = s;
        }
        const code = text.trim();
        contentHits.push({
          address: best ? best.addr : null,
          line: ln,
          code: code.length > 160 ? code.slice(0, 157) + '...' : code,
        });
      }
      const out = {
        path: buffer.path,
        language: buffer.language,
        search,
        matches: hits,
        content_matches: contentHits,
        ...(contentTotal > contentHits.length ? { content_matches_total: contentTotal } : {}),
        next: (hits.length || contentHits.length)
          ? 'Read a match: segment="<address>" (several at once: a list, e.g. ["31.21.1.3","31.21.1.13"]). matches are segment names; content_matches are code lines that contain the term.'
          : 'Nothing matched in names or code. Try another word, or full_skeleton=true for the whole map.',
      };
      if (!noLog) { try { const _r=Math.ceil(total.length/4), _a=Math.ceil(JSON.stringify(out).length/4); logCost("read_file", _r, _a); } catch{} }
      return out;
    }
    // no search provided -> prompt
    const prompt = {
      path: buffer.path,
      language: buffer.language,
      too_large: true,
      skeleton_tokens: _projTokens,
      total_segments: buffer.segments.length,
      message: `This file's map is ~${_projTokens} tokens (${_compact.length} lines). Pass search="<part of a function/class name>" to find segments, or full_skeleton=true for the whole map.`,
    };
    if (!noLog) { try { const _r=Math.ceil(total.length/4), _a=Math.ceil(JSON.stringify(prompt).length/4); logCost("read_file", _r, _a); } catch{} }
    return prompt;
  }
  const result = {
    path: buffer.path,
    language: buffer.language,
    bytes: total.length,
    lines: total.split('\n').length,
    // Truth hygiene: parse status is the architect's verdict, valid only for the
    // state it last checked. With pending edits the buffer is unverified — report
    // null ("unknown until verify"), never a stale claim from the pre-edit state.
    ...(buffer.editStack.length === 0 && buffer.hasParseErrors ? { parse_errors: true } : {}),
    ...(buffer.isDirty() ? { unsaved_edit: true } : {}),
    segments: _compact,
  };
    if (result.lines <= SMALL_FILE_THRESHOLD) result.full_content = total;

  // H5 — read-from-store validation (non-breaking probe). The buffer was just
  // parsed live; compare the freshly-built skeleton against the one stored at
  // last commit. When the stored content hash matches the current assembled
  // text (fresh), the stored skeleton should be identical to what we just
  // built — proving read-from-store can be trusted by the capstone. We only
  // attach a small `store_check` marker; we do NOT yet serve from the store.
  // Best-effort: never let this break a read.
  try {
    const _curHash = crypto.createHash('sha256').update(total, 'utf8').digest('hex');
    const _stored = getStoredSkeleton(buffer.path, _curHash);
    if (_stored && _stored.found) {
      if (_stored.fresh && Array.isArray(_stored.segments)) {
        // Filter stored the same way opSkeleton filters its visible list, then
        // compare the (n, id, kind, name, lines) tuples in order.
        const _storedVisible = _stored.segments.filter(s => !HIDDEN_KINDS.has(s.kind));
        let _match = _storedVisible.length === visibleSegments.length;
        if (_match) {
          for (let i = 0; i < visibleSegments.length; i++) {
            const a = visibleSegments[i], b = _storedVisible[i];
            if (a.id !== b.id || a.kind !== b.kind || a.name !== b.name || a.lines !== b.lines) {
              _match = false; break;
            }
          }
        }
        result.store_check = {
          fresh: true, version: _stored.version, segments_match: _match,
          stored_segments: _storedVisible.length, live_segments: visibleSegments.length,
        };
      } else {
        result.store_check = { fresh: false, version: _stored.version };
      }
    }
  } catch (sce) {
    console.error(`[read_file] store_check error: ${sce.message}`);
  }

  // Project membership lookup via master-architect.
  // Returns null for files irrelevant to any project; otherwise attaches
  // a `project` field describing membership status (loaded_now / already_loaded /
  // in_tree_not_indexed / unassigned) plus a hint for the LLM.
  try {
    // Drift check: if disk mtime is newer than what architect saw last,
    // the file was edited out-of-band. Auto-flag it unverified.
    const drift = checkAndHandleDrift(buffer.path);
    const projectInfo = getProjectInfoForFile(buffer.path);
    if (projectInfo) {
      if (drift.drifted && drift.was_verified) {
        projectInfo.drift_detected = true;
        projectInfo.drift_hint = 'File mtime is newer than architect record; status auto-reset to unverified. Re-verify if needed.';
      }
      // PATH 3 (H7/H8/H9): if this file is not yet placed in a project, file
      // it by its known links (auto-absorb unknown clusters into a real
      // project when a link resolves). Never prompts. Best-effort: a
      // placement failure must never break the read.
      if (projectInfo.status === 'in_tree_not_indexed' || projectInfo.status === 'unassigned') {
        try {
          const disc = discoverAndFileByLinks(buffer.path);
          if (disc && disc.acted) projectInfo.link_placement = disc;
        } catch (de) {
          console.error(`[read_file] link-discovery error: ${de.message}`);
        }
      }
      // Compact tag: which project and where this file sits in it. Internals
      // (status, numeric id, root path) stay out; warnings stay in.
      result.project = projectInfo.project_name
        ? {
            name: projectInfo.project_name,
            ...(projectInfo.file_address && projectInfo.file_address !== 'pending' ? { coordinate: projectInfo.file_address } : {}),
            ...(projectInfo.integrity_warnings ? { integrity_warnings: projectInfo.integrity_warnings } : {}),
            ...(projectInfo.drift_detected ? { drift_hint: projectInfo.drift_hint } : {}),
            hint: projectInfo.hint,
          }
        : { hint: projectInfo.hint };
    }
  } catch (err) {
    console.error(`[read_file] architect-link error: ${err.message}`);
  }

  delete result.store_check;   // internal consistency probe: logged, not shown
  if (!noLog) { try { const _r=Math.ceil(total.length/4), _a=Math.ceil(JSON.stringify(result).length/4); logCost("read_file", _r, _a); } catch{} }
  return result;
  }

function opReadSegment(buffer, address) {
  const seg = buffer.findSegment(address);
  if (!seg) return { error: `No segment at address "${address}"` };

  // A gap read directly must look like the <gap> markers in the skeleton:
  // no id and editable:false. Returning it like a normal segment (with an id
  // and kind "whitespace") invited edits that are then refused as a <gap>.
  if (seg.kind === 'whitespace' || seg.kind === 'gap') {
    return {
      address, kind: 'gap', name: '<gap>',
      lines: `${seg.startLine}-${seg.endLine}`,
      text: buffer.segmentText.get(seg.id) || '',
      editable: false,
      note: 'Separator between segments; it cannot be edited directly. Spacing is handled for you: insert, delete and move keep the neighbours\' spacing. To change blank lines, replace a neighbouring segment.',
    };
  }

  // A container never returns its assembled body, only its own opening
  // line(s). Its children are listed one level deep and read individually.
  // Only leaves return code, so what is shown is exactly what replace changes.
  const assembleSeg = (s) => buffer.segmentText.get(s.id) || '';

  // One-level child map (titles + addresses + line ranges, no bodies). A child
  // that is itself a container shows how many children it has; read it to
  // drill down. Deliberately NOT named "tree": markRead walks a tree and would
  // mark children as read although their code was never shown.
  const HIDDEN = new Set(['whitespace', 'gap']);
  // Each child also carries `code`: its first line of code. Bare names like
  // "(expr)", "c" or "(if_statement)" gave a model nothing to choose by, so it
  // read every child; with the first line it can see where to go.
  const _fileLines = buffer.assembleText().split('\n');
  const firstCode = (c) => {
    const t = (_fileLines[c.startLine - 1] || '').trim();
    return t.length > 120 ? t.slice(0, 117) + '...' : t;
  };
  const childMap = (s, addr) => (s.children || [])
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => !HIDDEN.has(c.kind))
    .map(({ c, n }) => {
      const node = { address: `${addr}.${n}`, id: c.id, kind: c.kind, name: c.name, code: firstCode(c), lines: `${c.startLine}-${c.endLine}` };
      const sub = (c.children || []).filter((k) => !HIDDEN.has(k.kind)).length;
      if (sub) node.children = sub;
      return node;
    });

  const _txt = assembleSeg(seg);
  try { const _r=Math.ceil((buffer.source||'').length/4), _a=Math.ceil((_txt||'').length/4); logCost("read_file", _r, _a); } catch{}

  const result = {
    id: seg.id, address, kind: seg.kind, name: seg.name,
    lines: `${seg.startLine}-${seg.endLine}`,
    text: _txt,
  };
  if (seg.children && seg.children.length > 0) {
    result.container = true;
    // Small containers are shown whole. Splitting a 39-line function into 20+
    // one-line reads cost far more calls than its tokens: the model could not
    // see the code, so it opened every piece. Up to SMALL_LINES / SMALL_CHARS
    // the full code comes back with each segment's first line labelled by its
    // address, and every part counts as read (it was shown), so any part can
    // be edited straight away. Bigger containers keep the child list.
    const SMALL_LINES = 60, SMALL_CHARS = 6000;
    const body = _fileLines.slice(seg.startLine - 1, seg.endLine);
    if (body.length <= SMALL_LINES && body.join('\n').length <= SMALL_CHARS) {
      const desc = [];
      const walkD = (s, addr, depth) => (s.children || []).forEach((c, i) => {
        if (HIDDEN.has(c.kind)) return;
        const a = `${addr}.${i + 1}`;
        desc.push({ a, c, depth });
        walkD(c, a, depth + 1);
      });
      walkD(seg, address, 1);
      // Label each line with the deepest segment that starts on it.
      const starts = new Map();
      for (const d of desc) {
        const prev = starts.get(d.c.startLine);
        if (!prev || d.depth > prev.depth) starts.set(d.c.startLine, d);
      }
      result.labelled_code = body.map((ln, i) => {
        const d = starts.get(seg.startLine + i);
        if (d) return `[${d.a}] ${ln}`;
        return i === 0 ? `[${address}] ${ln}` : ln;
      }).join('\n');
      delete result.text;
      // Not enumerable: markRead walks it to unlock every shown part, but it
      // stays out of the JSON answer (the labels already carry the addresses).
      Object.defineProperty(result, 'tree', { value: desc.map((d) => ({ address: d.a })), enumerable: false });
      result.note = `Shown whole (small block). Each [address] marks where that part starts; unlabelled lines belong to the part above. Every part is now readable and editable by its address. Replace on "${address}" itself changes only its first line(s).`;
    } else {
      result.children = childMap(seg, address);
      result.note = `Container: 'text' is only its opening line(s), not its body. Read a child (segment="${address}.<n>") to see its code; several at once with a list. Replace on this address changes only those opening line(s).`;
    }
  }
  return result;
}

function opReplace(buffer, address, content) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const seg = buffer.findSegment(address);
  if (!seg) return { error: `No segment at address "${address}"` };
  if (seg.kind === 'whitespace' || seg.kind === 'gap') {
    return { error: `Address "${address}" is a <gap> (structural whitespace separator) and cannot be edited. Gaps are shown for visibility only.` };
  }
  const prev = buffer.segmentText.get(seg.id);
  if (prev === content) return { changed: false, message: 'segment text unchanged' };
  buffer.segmentText.set(seg.id, content);
  buffer.pushUndoEntry({ kind: 'replace', segId: seg.id, prevText: prev });
  buffer.invalidateVerify('replace');
  return {
    replaced: address, id: seg.id,
    bytes_before: prev.length, bytes_after: content.length,
    dirty: buffer.isDirty(),
  };
}

// Whole-block replace as ONE edit (a function, loop, class ... with all its parts). The plain replace on a
// container changes only its first line, so: insert the new block right after the old one, delete the old one,
// and fold both inverse entries into one compound entry. The one-edit-per-transaction guard, verify, commit and
// undo all see a single edit. If the delete fails, the insert is rolled back and the buffer is as before.
function dropEditRows(entries) {
  for (const e of entries) {
    if (e && e.rowId) { try { getDb().prepare('DELETE FROM edits WHERE id = ?').run(e.rowId); } catch {} }
  }
}

function opReplaceBlock(buffer, address, nextAnchor, content) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const seg = buffer.findSegment(address);
  if (!seg) return { error: `No segment at address "${address}"` };
  if (seg.kind === 'whitespace' || seg.kind === 'gap') {
    return { error: `Address "${address}" is a <gap> (structural whitespace separator) and cannot be edited.` };
  }
  const before = buffer.editStack.length;
  const next = nextAnchor || 'end';
  let ins = opInsert(buffer, address, next, content);
  if (next !== 'end' && ins && typeof ins.error === 'string' && /No segment at address/.test(ins.error)) {
    ins = opInsert(buffer, address, 'end', content);
  }
  if (!ins || ins.error) {
    const undoneIns = buffer.editStack.splice(before);
    for (const e of undoneIns.reverse()) applyInverse(buffer, e);
    dropEditRows(undoneIns);
    return ins || { error: 'the new block could not be placed' };
  }
  const del = opDelete(buffer, [address]);
  if (!del || del.error) {
    const undone = buffer.editStack.splice(before);
    for (const e of [...undone].reverse()) applyInverse(buffer, e);
    dropEditRows(undone);
    buffer.invalidateVerify('replace_block rolled back');
    return del || { error: 'the old block could not be removed' };
  }
  // An insert brings its own leading separator (nested: a copy of the sibling spacing; top level: the
  // language's standard blank lines). In the old block's place the spacing before it (the parent's header
  // or the previous gap) already exists, so drop the duplicate.
  const insId = ins.inserted && ins.inserted.id;
  if (insId) {
    const t = buffer.segmentText.get(insId) || '';
    buffer.segmentText.set(insId, t.replace(/^\n+[ \t]*/, ''));
  }
  const entries = buffer.editStack.splice(before);
  const last = entries[entries.length - 1];
  buffer.editStack.push({ ts: last.ts, kind: 'compound', segId: last.segId, entries });
  buffer.invalidateVerify('replace_block');
  return { replaced: address, block: true, dirty: buffer.isDirty() };
}

function opDelete(buffer, addresses) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const targets = [];
  for (const a of addresses) {
    const seg = buffer.findSegment(a);
    if (!seg) return { error: `No segment at address "${a}"` };
    if (seg.kind === 'whitespace' || seg.kind === 'gap') {
      return { error: `Address "${a}" is a <gap> (structural whitespace separator) and cannot be deleted. Gaps are shown for visibility only.` };
    }
    targets.push(seg);
  }
  for (const seg of targets) {
    const idx = buffer.segments.indexOf(seg);
    // Separator ownership: separators live in gap segments, so removing a
    // segment from between two gaps would leave both of them (two newlines →
    // an empty line where the deleted line was). Take ONE adjacent gap with it:
    // the one before when there is one and the segment is last or also
    // followed by a gap; the one after when the segment is first in its list.
    // A segment with no gap before it (a fresh insert carries its own leading
    // separator) keeps its neighbours untouched. The removed gap is recorded
    // so undo restores it.
    const orphanGap = (list, i) => {
      const isGapSeg = (s) => !!s && (s.kind === 'whitespace' || s.kind === 'gap');
      const before = list[i - 1], after = list[i + 1];
      let gi = -1;
      if (isGapSeg(before) && (isGapSeg(after) || i === list.length - 1)) gi = i - 1;
      else if (i === 0 && isGapSeg(after)) gi = i + 1;
      if (gi === -1) return null;
      return { index: gi, segment: list[gi], text: buffer.segmentText.get(list[gi].id) || '' };
    };
    const dropGap = (list, gap) => {
      if (!gap) return;
      const gIdx = list.indexOf(gap.segment);
      if (gIdx !== -1) list.splice(gIdx, 1);
      buffer.segmentText.delete(gap.segment.id);
    };
    if (idx !== -1) {
      // Top-level segment — delete directly
      const prevChildren = new Map();
      if (seg.children) for (const ch of seg.children) prevChildren.set(ch.id, buffer.segmentText.get(ch.id));
      const removedGap = orphanGap(buffer.segments, idx);
      buffer.pushUndoEntry({
        kind: 'delete',
        segId: seg.id,
        position: idx,
        segment: seg,
        prevText: buffer.segmentText.get(seg.id),
        prevChildren,
        removedGap,
      });
      buffer.segments.splice(idx, 1);
      buffer.segmentText.delete(seg.id);
      dropGap(buffer.segments, removedGap);
    } else {
      // Nested segment — remove it from its parent's children, exactly like the
      // top-level case removes it from buffer.segments. The parent's own text
      // (its opening line) is never touched: assembleText emits children
      // separately, so removing the child from the list IS the delete.
      const found = findParentOf(buffer.segments, seg);
      if (!found) return { error: `Segment "${seg.id}" not found in buffer` };
      const { parent, childIndex } = found;
      const removedGap = orphanGap(parent.children, childIndex);
      buffer.pushUndoEntry({
        kind: 'nested_delete',
        segId: seg.id,
        parentId: parent.id,
        childIndex,
        segment: seg,
        prevText: buffer.segmentText.get(seg.id) || '',
        prevParentText: buffer.segmentText.get(parent.id) || '',
        removedGap,
      });
      parent.children.splice(childIndex, 1);
      dropGap(parent.children, removedGap);
      // If parent has no more children, remove the children array
      if (parent.children.length === 0) delete parent.children;
      buffer.segmentText.delete(seg.id);
      // Also remove any grandchildren text entries
      if (seg.children) {
        for (const ch of seg.children) buffer.segmentText.delete(ch.id);
      }
    }
  }
  buffer.invalidateVerify('delete');
  return {
    deleted: targets.map((t, i) => ({ address: String(addresses[i]), id: t.id, name: t.name })),
    note: 'Saving re-segments the file, so read again after saving to get the final coordinates.',
    dirty: buffer.isDirty(),
  };
}
function opInsert(buffer, betweenA, betweenB, content) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const A = String(betweenA).trim().toLowerCase();
  const B = String(betweenB).trim().toLowerCase();

  let aIdx, bIdx, parentSeg = null;
  if (A === 'start' || A === '0') {
    aIdx = -1;
  } else {
    const segA = buffer.findSegment(A);
    if (!segA) return { error: `No segment at address "${betweenA}"` };
    aIdx = buffer.segments.indexOf(segA);
    if (aIdx === -1) {
      // Nested — find parent
      const foundA = findParentOf(buffer.segments, segA);
      if (!foundA) return { error: `Segment "${betweenA}" not found in buffer` };
      parentSeg = foundA.parent;
      aIdx = foundA.childIndex;
    }
  }
  if (B === 'end' || B === '-1') {
    bIdx = parentSeg ? parentSeg.children.length : buffer.segments.length;
  } else {
    const segB = buffer.findSegment(B);
    if (!segB) return { error: `No segment at address "${betweenB}"` };
    if (parentSeg) {
      // Both must be in the same parent
      const foundB = findParentOf(buffer.segments, segB);
      if (!foundB || foundB.parent !== parentSeg) {
        return { error: `Segments ${betweenA} and ${betweenB} are not siblings in the same parent.` };
      }
      bIdx = foundB.childIndex;
    } else {
      bIdx = buffer.segments.indexOf(segB);
      if (bIdx === -1) {
        // B is nested too — find parent
        const foundB = findParentOf(buffer.segments, segB);
        if (!foundB) return { error: `Segment "${betweenB}" not found in buffer` };
        parentSeg = foundB.parent;
        // Re-resolve A in the parent's children
        if (A === 'start' || A === '0') {
          aIdx = -1;
        } else {
          const segA2 = buffer.findSegment(A);
          const foundA2 = findParentOf(buffer.segments, segA2);
          if (!foundA2 || foundA2.parent !== parentSeg) {
            return { error: `Segments ${betweenA} and ${betweenB} are not siblings in the same parent.` };
          }
          aIdx = foundA2.childIndex;
        }
        bIdx = foundB.childIndex;
      }
    }
  }
  // Adjacency check — for nested segments, whitespace gaps between children are normal
  if (parentSeg) {
    // Check that all segments between aIdx and bIdx are whitespace/gaps
    let adjacent = true;
    for (let k = aIdx + 1; k < bIdx; k++) {
      const between = parentSeg.children[k];
      if (between && between.kind !== 'whitespace' && between.kind !== 'gap') {
        adjacent = false;
        break;
      }
    }
    if (!adjacent) {
      return { error: `Segments ${betweenA} and ${betweenB} are not adjacent. They must bracket the gap directly.` };
    }
  } else if (bIdx !== aIdx + 1) {
    // Allow whitespace/gap segments in between — they're invisible to the user
    let adjacent = true;
    for (let i = aIdx + 1; i < bIdx; i++) {
      const between = buffer.segments[i];
      if (between && between.kind !== 'whitespace' && between.kind !== 'gap') {
        adjacent = false;
        break;
      }
    }
    if (!adjacent) {
      return { error: `Segments ${betweenA} and ${betweenB} are not adjacent. They must bracket the gap directly.` };
    }
  }
  // Gap anchors: the agent may name a <gap> as one side of the insert (e.g.
  // between "9" and the gap "10"). The separator logic below needs real
  // neighbours: with a gap as anchor it finds no gap to copy and falls back to
  // the language default ("\n\n\n" for Python), which produced the 4-line
  // insert (2 blank lines before, 1 after). Step each side off any gap to the
  // nearest real segment, so the gaps sit between A and B exactly as when the
  // agent names the real neighbours.
  {
    const anchorList = parentSeg ? (parentSeg.children || []) : buffer.segments;
    const isGapAnchor = (s) => !!s && (s.kind === 'whitespace' || s.kind === 'gap');
    // A gap that holds code (a body's opening "{" + indent, a ":") is a real anchor: stepping over it put an
    // insert before the first statement of a body in front of the "{" ("){ ...new... }{").
    const isPureGap = (s) => isGapAnchor(s) && /^\s*$/.test(buffer.segmentText.get(s.id) || '');
    while (aIdx >= 0 && isPureGap(anchorList[aIdx])) aIdx--;
    while (bIdx < anchorList.length && isGapAnchor(anchorList[bIdx])) bIdx++;
  }

  // Separator normalization (top-level): assembleText() joins segments with '',
  // all separators live in gap segments — and a fresh insert has no gaps around
  // it, so raw content would glue onto the preceding segment. Detach it.
  // Spacing follows the neighbours: the new segment lands right after A, before
  // the existing gap(s) between A and B, so it gets a copy of that same gap in
  // front of it — two imports stay tight, two functions keep their blank lines.
  // Only where there is no gap to copy (start of file, end of file) does the
  // language default apply.
  if (!parentSeg) {
    const sep = buffer.language === 'python' ? '\n\n\n' : '\n\n';
    const isGapSeg = (s) => !!s && (s.kind === 'whitespace' || s.kind === 'gap');
    let between = '';
    for (let i = aIdx + 1; i < bIdx; i++) {
      const s = buffer.segments[i];
      if (isGapSeg(s)) between += buffer.segmentText.get(s.id) || '';
    }
    const body = content.replace(/^\n+/, '').replace(/\n+$/, '');
    if (aIdx === -1) {
      // top of file: content first, then the default separator before B
      content = body + (bIdx < buffer.segments.length ? sep : '\n');
    } else if (between) {
      content = between + body;
    } else {
      if (!content.startsWith('\n')) content = sep + content;
      if (!content.endsWith('\n')) content += '\n';
    }
  }
  let name = '(inserted)', kind = 'inserted';
  // Segment naming parse removed: the architect names segments at commit.
  // Single source of truth — read_file forms no structural opinions of its own.
  // Until commit, an inserted segment honestly reports kind='inserted'.

  const newSeg = {
    id: freshId(), kind, name,
    startByte: 0, endByte: content.length, startLine: 0, endLine: 0,
  };

  if (parentSeg) {
    // Nested insert — add child to parent's children array
    const insertAt = aIdx + 1;
    if (!parentSeg.children) parentSeg.children = [];
    parentSeg.children.splice(insertAt, 0, newSeg);
    // Spacing: existing gaps stay byte-identical (same rule as reorderBetweenGaps).
    // The new child gets a copy of the spacing its siblings use (chosen below),
    // so it is spaced and indented like them.
    const isGapSeg = (s) => !!s && (s.kind === 'whitespace' || s.kind === 'gap');
    const isPureGapSeg = (s) => isGapSeg(s) && /^\s*$/.test(buffer.segmentText.get(s.id) || '');
    // Spacing to copy: the gap most siblings have in front of them, so the new
    // child follows the block's normal rhythm. Copying only the nearest gap
    // inherited an author's one-off blank line (at the end of a block the
    // nearest gap is the one before). Candidates are the gaps in front of a real
    // child, never the closing gap before the parent's end, which sits one level
    // shallower. Ties go to the tightest spacing. With no candidate at all, fall
    // back to the nearest gap as before.
    const sepGap = (() => {
      const kids = parentSeg.children;
      const counts = new Map();
      kids.forEach((s, i) => {
        if (!isGapSeg(s) || !/^\s*$/.test(buffer.segmentText.get(s.id) || '')) return;   // never a gap holding code
        const next = kids.slice(i + 1).find((k) => k !== newSeg && !isGapSeg(k));
        if (!next) return;
        const text = buffer.segmentText.get(s.id) || '';
        const c = counts.get(text) || { gap: s, n: 0 };
        c.n += 1;
        counts.set(text, c);
      });
      const newlines = (t) => (t.match(/\n/g) || []).length;
      let best = null;
      for (const [text, c] of counts) {
        if (!best || c.n > best.n || (c.n === best.n && newlines(text) < newlines(best.text))) best = { gap: c.gap, n: c.n, text };
      }
      return best ? best.gap
        : (kids.slice(insertAt + 1).find(isPureGapSeg) || kids.slice(0, insertAt).reverse().find(isPureGapSeg));
    })();
    const sepText = sepGap ? (buffer.segmentText.get(sepGap.id) || '\n') : '\n';
    const prevKid = parentSeg.children[insertAt - 1];
    const prevKidText = prevKid ? (buffer.segmentText.get(prevKid.id) || '') : '';
    if (prevKid && isGapSeg(prevKid) && !/^\s*$/.test(prevKidText)) {
      // Right after a gap that holds code (the body's "{" + indent): that gap already ends with the first
      // line's indent, so the content starts there; newline + the same indent go after it, in front of the
      // old first statement (which had no spacing of its own).
      const ind = (prevKidText.match(/\n([ \t]*)$/) || ['', ''])[1];
      content = content.replace(/^(?:[ \t]*\n)+/, '').replace(/^[ \t]+/, '').replace(/\n+$/, '') + '\n' + ind;
    } else if (!content.startsWith(sepText)) {
      // Leading empty lines in the content ask for blank lines above it: keep
      // them as clean blank lines (no stray indent) in front of the copied
      // spacing, which brings the indent for the first code line itself.
      const lead = (content.match(/^(?:[ \t]*\n)+/) || [''])[0];
      const blanks = (lead.match(/\n/g) || []).length;
      content = '\n'.repeat(blanks) + sepText + content.slice(lead.length).replace(/^[ \t]+/, '');
    }
    buffer.segmentText.set(newSeg.id, content);

    
    
    
    
    

    buffer.originalText.set(newSeg.id, '');
    buffer.pushUndoEntry({ kind: 'nested_insert', segId: newSeg.id, parentId: parentSeg.id, childIndex: insertAt, prevParentText: buffer.segmentText.get(parentSeg.id) || '' });
    buffer.invalidateVerify('insert');

    return {
      inserted: { id: newSeg.id, name: newSeg.name, kind: newSeg.kind, position: insertAt + 1, parent: parentSeg.id },
      total_segments: buffer.segments.length,
      dirty: buffer.isDirty(),
    };
  } else {
    // Top-level insert
    const insertAt = aIdx + 1;
    buffer.segments.splice(insertAt, 0, newSeg);
    buffer.segmentText.set(newSeg.id, content);
    buffer.originalText.set(newSeg.id, '');
    buffer.pushUndoEntry({ kind: 'insert', segId: newSeg.id });
    buffer.invalidateVerify('insert');

    return {
      inserted: { id: newSeg.id, name: newSeg.name, kind: newSeg.kind, position: insertAt + 1 },
      total_segments: buffer.segments.length,
      dirty: buffer.isDirty(),
    };
  }
}
// =============================================================================
// opMove — reorder a segment in the file
// =============================================================================
//
// Anchors the move with neighbor seg_ids captured at time of move so undo can
// place the segment back exactly even after subsequent edits to OTHER segments.
//
// args: segId or address, plus exactly one of: after, before
// after: 'start' | seg_id/address — move so seg lands right after this anchor
// before: 'end'   | seg_id/address — move so seg lands right before this anchor

function opMove(buffer, segAddress, anchor) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const seg = buffer.findSegment(segAddress);
  if (!seg) return { error: `No segment at address "${segAddress}"` };
  if (seg.kind === 'whitespace' || seg.kind === 'gap') {
    return { error: `Address "${segAddress}" is a <gap> (structural whitespace separator) and cannot be moved. Gaps are shown for visibility only.` };
  }
  const fromIdx = buffer.segments.indexOf(seg);

  if (fromIdx === -1) {
    // Nested segment — move within parent's children
    const found = findParentOf(buffer.segments, seg);
    if (!found) return { error: `Segment "${seg.id}" not found in buffer` };
    const { parent, childIndex: fromChildIdx } = found;

    if (!anchor || (!anchor.after && !anchor.before)) {
      return { error: 'move requires either after:"<address|start>" or before:"<address|end>"' };
    }
    if (anchor.after && anchor.before) {
      return { error: 'move requires exactly one of after / before, not both' };
    }

    // Resolve destination among ALL children (gaps included), since gaps are
    // now visible/addressable siblings. Anchors refer to whatever child address
    // the caller saw in the skeleton/read output.
    let destChildIdx;
    if (anchor.after) {
      const a = String(anchor.after).trim().toLowerCase();
      if (a === 'start' || a === '0') {
        destChildIdx = 0;
      } else {
        const ref = buffer.findSegment(anchor.after);
        if (!ref) return { error: `No segment at address "${anchor.after}"` };
        const refFound = findParentOf(buffer.segments, ref);
        if (!refFound || refFound.parent !== parent) return { error: `Anchor "${anchor.after}" is not a sibling in the same parent` };
        if (ref.id === seg.id) return { error: 'cannot move a segment relative to itself' };
        destChildIdx = refFound.childIndex + 1;
      }
    } else {
      const a = String(anchor.before).trim().toLowerCase();
      if (a === 'end' || a === '-1') {
        destChildIdx = parent.children.length;
      } else {
        const ref = buffer.findSegment(anchor.before);
        if (!ref) return { error: `No segment at address "${anchor.before}"` };
        const refFound = findParentOf(buffer.segments, ref);
        if (!refFound || refFound.parent !== parent) return { error: `Anchor "${anchor.before}" is not a sibling in the same parent` };
        if (ref.id === seg.id) return { error: 'cannot move a segment relative to itself' };
        destChildIdx = refFound.childIndex;
      }
    }

    if (destChildIdx === fromChildIdx || destChildIdx === fromChildIdx + 1) {
      return { changed: false, message: 'segment already at requested position' };
    }

    // Simple array reorder. assembleText() walks parent.children (prefix + each
    // child + suffix), so reordering the array IS the move. Gaps are real,
    // visible, addressable children — the caller decides whether to move a gap
    // along with an element. We do NOT auto-rebuild or synthesize separators
    // here (that corrupted prefix/suffix); whitespace is whatever the visible
    // gap children say it is. Parent prefix/suffix text is never touched.
    const prevChildOrder = parent.children.map(c => c.id);
    parent.children.splice(0, parent.children.length, ...reorderBetweenGaps(parent.children, seg, destChildIdx));
    const adjusted = parent.children.indexOf(seg);

    buffer.pushUndoEntry({
      kind: 'nested_move',
      segId: seg.id,
      parentId: parent.id,
      prevChildIndex: fromChildIdx,
      prevChildOrder,
    });
    buffer.invalidateVerify('move');

    const parentAddr = String(segAddress).split('.').slice(0, -1).join('.');
    return {
      moved: { id: seg.id, name: seg.name, from: String(segAddress), to: `${parentAddr}.${adjusted + 1}`, parent: parentAddr },
      note: 'Coordinates are for this buffer. Saving re-segments the file, so read again after saving to get the final coordinates.',
      dirty: buffer.isDirty(),
    };
  }

  // Top-level move
  if (!anchor || (!anchor.after && !anchor.before)) {
    return { error: 'move requires either after:"<address|start>" or before:"<address|end>"' };
  }
  if (anchor.after && anchor.before) {
    return { error: 'move requires exactly one of after / before, not both' };
  }

  let destIdx;
  if (anchor.after) {
    const a = String(anchor.after).trim().toLowerCase();
    if (a === 'start' || a === '0') {
      destIdx = 0;
    } else {
      const ref = buffer.findSegment(anchor.after);
      if (!ref) return { error: `No segment at address "${anchor.after}"` };
      const refIdx = buffer.segments.indexOf(ref);
      if (refIdx === -1) return { error: `Anchor "${anchor.after}" is nested; use nested move within the same parent.` };
      if (ref.id === seg.id) return { error: 'cannot move a segment relative to itself' };
      destIdx = refIdx + 1;
    }
  } else {
    const a = String(anchor.before).trim().toLowerCase();
    if (a === 'end' || a === '-1') {
      destIdx = buffer.segments.length;
    } else {
      const ref = buffer.findSegment(anchor.before);
      if (!ref) return { error: `No segment at address "${anchor.before}"` };
      const refIdx = buffer.segments.indexOf(ref);
      if (refIdx === -1) return { error: `Anchor "${anchor.before}" is nested; use nested move within the same parent.` };
      if (ref.id === seg.id) return { error: 'cannot move a segment relative to itself' };
      destIdx = refIdx;
    }
  }

  const oldBeforeId = fromIdx > 0 ? buffer.segments[fromIdx - 1].id : null;
  const oldAfterId  = fromIdx < buffer.segments.length - 1 ? buffer.segments[fromIdx + 1].id : null;

  if (destIdx === fromIdx || destIdx === fromIdx + 1) {
    return { changed: false, message: 'segment already at requested position' };
  }

  const prevOrder = buffer.segments.map(s => s.id);
  buffer.segments.splice(0, buffer.segments.length, ...reorderBetweenGaps(buffer.segments, seg, destIdx));
  const adjustedDest = buffer.segments.indexOf(seg);

  buffer.pushUndoEntry({
    kind: 'move',
    segId: seg.id,
    prevPosition: fromIdx,
    neighborBeforeId: oldBeforeId,
    neighborAfterId:  oldAfterId,
    prevOrder,
  });
  buffer.invalidateVerify('move');

  return {
    moved: { id: seg.id, name: seg.name, from: String(segAddress), to: String(adjustedDest + 1) },
    note: 'Coordinates are for this buffer. Saving re-segments the file, so read again after saving to get the final coordinates.',
    dirty: buffer.isDirty(),
  };
}
// =============================================================================
// opCommentOut / opUncomment — disable a segment for debugging
// =============================================================================
//
// comment_out: prefix every line with the language's line-comment marker
// uncomment: strip a uniform line-comment prefix
// Both routed through opReplace so they get a regular replace undo entry.

// deactivate: switch code off. Each line gets "<marker> [off] " after its
// indentation, so the code stays readable and activate removes exactly what
// was added. A container is switched off as a whole (its own text is only its
// opening line, so marking just that would break the code).
function opCommentOut(buffer, address) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const seg = buffer.findSegment(address);
  if (!seg) return { error: `No segment at address "${address}"` };
  if (seg.kind === 'whitespace' || seg.kind === 'gap') return { error: `Address "${address}" is a <gap> and cannot be deactivated.` };
  if (seg.kind === 'deactivated') return { changed: false, message: 'This code is already deactivated.' };
  if (seg.kind === 'comment_block') return { error: 'This is a comment, not code: there is nothing to deactivate.' };
  const marker = commentMarker(buffer.language);
  if (!marker) return { error: `deactivate is not supported for ${buffer.language} files (no line-comment syntax).` };
  const fullText = (s) => ((s.children && s.children.length)
    ? (buffer.segmentText.get(s.id) || '') + s.children.map(fullText).join('') + (buffer.parentSuffix.get(s.id) || '')
    : (buffer.segmentText.get(s.id) || ''));
  const cur = fullText(seg);
  const off = `${marker} [off] `;
  const wrapped = cur.split('\n').map((line) => (line.trim() ? line.replace(/^(\s*)/, `$1${off}`) : line)).join('\n');
  if (cur === wrapped) return { changed: false, message: 'The segment is empty.' };
  if (!(seg.children && seg.children.length)) return opReplace(buffer, address, wrapped);
  // Container: it becomes one deactivated leaf holding its whole text.
  const prevText = buffer.segmentText.get(seg.id);
  for (const ch of allSegmentsFlat(seg.children)) buffer.segmentText.delete(ch.id);
  delete seg.children;
  buffer.parentSuffix.delete(seg.id);
  buffer.segmentText.set(seg.id, wrapped);
  buffer.pushUndoEntry({ kind: 'replace', segId: seg.id, prevText });
  buffer.invalidateVerify('replace');
  return { replaced: address, id: seg.id, bytes_before: cur.length, bytes_after: wrapped.length, dirty: buffer.isDirty() };
}

// activate: switch deactivated code back on. Only switched-off code qualifies
// (lines carrying the [off] marker, or a segment the segmenter recognised as
// deactivated code commented out by hand). A normal comment is refused, so
// prose can never be turned into broken code.
function opUncomment(buffer, address) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  const seg = buffer.findSegment(address);
  if (!seg) return { error: `No segment at address "${address}"` };
  const marker = commentMarker(buffer.language);
  if (!marker) return { error: `activate is not supported for ${buffer.language} files (no line-comment syntax).` };
  const cur = buffer.segmentText.get(seg.id) || '';
  const lines = cur.split('\n');
  const m = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const offRe = new RegExp(`^(\\s*)${m} \\[off\\] ?`);
  const plainRe = new RegExp(`^(\\s*)${m} ?`);
  const isBlank = (l) => !l.trim();
  const allOff = lines.every((l) => isBlank(l) || offRe.test(l));
  if (!allOff && seg.kind !== 'deactivated') {
    return { error: 'This is a comment, not switched-off code: there is nothing to activate.' };
  }
  if (!lines.every((l) => isBlank(l) || plainRe.test(l))) {
    return { error: `Only code commented out with "${marker}" line comments can be activated.` };
  }
  // Remove exactly the [off] marker where it is present, otherwise the plain
  // comment marker (code commented out by hand).
  const stripped = lines.map((l) => (isBlank(l) ? l : (offRe.test(l) ? l.replace(offRe, '$1') : l.replace(plainRe, '$1')))).join('\n');
  if (cur === stripped) return { changed: false, message: 'Nothing to activate.' };
  return opReplace(buffer, address, stripped);
}

// =============================================================================
// applyInverse + opUndo
// =============================================================================

function applyInverse(buffer, entry) {
  if (entry.kind === 'compound') {
    // one edit made of several steps (replace_block): undo them newest first, drop their rows
    for (const e of [...entry.entries].reverse()) applyInverse(buffer, e);
    dropEditRows(entry.entries);
    return;
  }
  if (entry.kind === 'replace') {
    buffer.segmentText.set(entry.segId, entry.prevText);
    return;
  }
  if (entry.kind === 'delete') {
    // Re-insert the segment and the gap that was taken with it (if any) in
    // ascending original index order, so both land exactly where they were.
    const items = [{ index: entry.position, segment: entry.segment, id: entry.segId, text: entry.prevText }];
    if (entry.removedGap) items.push({ index: entry.removedGap.index, segment: entry.removedGap.segment, id: entry.removedGap.segment.id, text: entry.removedGap.text });
    items.sort((x, y) => x.index - y.index);
    for (const it of items) {
      buffer.segments.splice(Math.min(it.index, buffer.segments.length), 0, it.segment);
      buffer.segmentText.set(it.id, it.text);
    }
    if (entry.prevChildren) {
      for (const [id, text] of entry.prevChildren) buffer.segmentText.set(id, text);
    }
    return;
  }
  if (entry.kind === 'insert') {
    const idx = buffer.segments.findIndex(s => s.id === entry.segId);
    if (idx >= 0) buffer.segments.splice(idx, 1);
    buffer.segmentText.delete(entry.segId);
    return;
  }
  if (entry.kind === 'move') {
    if (Array.isArray(entry.prevOrder) && restoreOrder(buffer.segments, entry.prevOrder)) return;
    // Find the seg by id, splice out from its current position, splice it in
    // such that its old neighbors are restored. If the old neighbors are gone
    // (deleted in a later op) this should never happen because LIFO is enforced.
    const cur = buffer.segments.findIndex(s => s.id === entry.segId);
    if (cur < 0) throw new Error(`undo move: seg ${entry.segId} no longer in buffer`);
    const [seg] = buffer.segments.splice(cur, 1);
    let target = entry.prevPosition;
    // Resolve via neighbors if possible (they are the source of truth)
    if (entry.neighborBeforeId) {
      const refIdx = buffer.segments.findIndex(s => s.id === entry.neighborBeforeId);
      if (refIdx >= 0) target = refIdx + 1;
    } else if (entry.neighborAfterId) {
      const refIdx = buffer.segments.findIndex(s => s.id === entry.neighborAfterId);
      if (refIdx >= 0) target = refIdx;
    }
    target = Math.max(0, Math.min(target, buffer.segments.length));
    buffer.segments.splice(target, 0, seg);
    return;
  }
  if (entry.kind === 'nested_delete') {
    // Restore child (and the gap taken with it, if any) into the parent's
    // children array, in ascending original index order.
    const parent = allSegmentsFlat(buffer.segments).find(s => s.id === entry.parentId);
    if (!parent) throw new Error(`undo nested_delete: parent ${entry.parentId} not found`);
    if (!parent.children) parent.children = [];
    const items = [{ index: entry.childIndex, segment: entry.segment, id: entry.segId, text: entry.prevText }];
    if (entry.removedGap) items.push({ index: entry.removedGap.index, segment: entry.removedGap.segment, id: entry.removedGap.segment.id, text: entry.removedGap.text });
    items.sort((x, y) => x.index - y.index);
    for (const it of items) {
      parent.children.splice(Math.min(it.index, parent.children.length), 0, it.segment);
      buffer.segmentText.set(it.id, it.text);
    }
    buffer.segmentText.set(entry.parentId, entry.prevParentText);
    return;
  }
  if (entry.kind === 'nested_insert') {
    // Remove the inserted child from parent
    const parent = allSegmentsFlat(buffer.segments).find(s => s.id === entry.parentId);
    if (!parent) throw new Error(`undo nested_insert: parent ${entry.parentId} not found`);
    if (parent.children) {
      const idx = parent.children.findIndex(c => c.id === entry.segId);
      if (idx >= 0) parent.children.splice(idx, 1);
      if (parent.children.length === 0) delete parent.children;
    }
    buffer.segmentText.delete(entry.segId);
    buffer.segmentText.set(entry.parentId, entry.prevParentText);
    return;
  }
  if (entry.kind === 'nested_move') {
    // Restore child to its previous index in the parent's children array.
    // Gaps are visible siblings and were not rebuilt by the move, so a simple
    // index restore fully reverts. Parent prefix/suffix are never touched.
    const parent = allSegmentsFlat(buffer.segments).find(s => s.id === entry.parentId);
    if (!parent || !parent.children) throw new Error(`undo nested_move: parent ${entry.parentId} not found`);
    if (Array.isArray(entry.prevChildOrder) && restoreOrder(parent.children, entry.prevChildOrder)) return;
    const curIdx = parent.children.findIndex(c => c.id === entry.segId);
    if (curIdx < 0) throw new Error(`undo nested_move: seg ${entry.segId} not in parent`);
    const [seg] = parent.children.splice(curIdx, 1);
    const target = Math.min(entry.prevChildIndex, parent.children.length);
    parent.children.splice(target, 0, seg);
    return;
  }
  throw new Error(`Unknown undo entry kind: ${entry.kind}`);
}

function lifoCheck(buffer, entry) {
  // Out-of-order undo of a structural op is unsafe — neighbors may have shifted
  // due to later structural ops. Refuse with a clear error pointing at undo:true.
  if (!STRUCTURAL_OPS.has(entry.kind)) return null;
  if (!entry.rowId) return null;          // row-tracking unavailable; skip check
  const blockers = dbCountStructuralAfter(buffer.path, entry.rowId);
  if (blockers > 0) {
    return {
      error: `Cannot undo this ${entry.kind} out of order: ${blockers} newer structural op(s) (insert/delete/move) must be undone first. Use undo:true to step back, or undo:"all" to revert everything.`,
    };
  }
  return null;
}

function opUndo(buffer, target) {
  if (buffer.readonly) throw new Error('read buffer is not editable — edits go to the edit buffer (open the segment for edit first)');
  if (target === 'all') {
    if (buffer.editStack.length === 0) {
      return { reverted: 'all', dirty: buffer.isDirty(), message: 'nothing to undo' };
    }
    while (buffer.editStack.length > 0) {
      const entry = buffer.editStack.pop();
      applyInverse(buffer, entry);
    }
    dbWipePath(buffer.path);
    buffer.invalidateVerify('undo all');
    return { reverted: 'all', dirty: buffer.isDirty() };
  }

  if (target === true || target === 'true') {
    if (buffer.editStack.length === 0) return { error: 'Nothing to undo' };
    const entry = buffer.editStack.pop();
    applyInverse(buffer, entry);
    if (entry.rowId) {
      try { getDb().prepare('DELETE FROM edits WHERE id = ?').run(entry.rowId); } catch {}
    }
    buffer.invalidateVerify('undo last');
    return { reverted: entry.segId, kind: entry.kind, dirty: buffer.isDirty() };
  }

  // undo a specific segId / address
  let segId;
  const s = String(target).trim();
  if (s.startsWith('seg_')) {
    segId = s;
  } else {
    const seg = buffer.findSegment(target);
    if (!seg) return { error: `No segment at address "${target}"` };
    segId = seg.id;
  }
  let foundIdx = -1;
  for (let i = buffer.editStack.length - 1; i >= 0; i--) {
    if (buffer.editStack[i].segId === segId) { foundIdx = i; break; }
  }
  if (foundIdx === -1) return { error: `No undo entry for segment ${segId}` };

  const entry = buffer.editStack[foundIdx];
  // LIFO check for structural ops
  const lifoErr = lifoCheck(buffer, entry);
  if (lifoErr) return lifoErr;

  buffer.editStack.splice(foundIdx, 1);
  applyInverse(buffer, entry);
  if (entry.rowId) {
    try { getDb().prepare('DELETE FROM edits WHERE id = ?').run(entry.rowId); } catch {}
  }
  buffer.invalidateVerify(`undo ${segId}`);
  return { reverted: segId, kind: entry.kind, dirty: buffer.isDirty() };
}

// =============================================================================
// opDiff / opVerify / opCommit / opDiscard / opStatus
// =============================================================================

function opDiff(buffer) {
  if (!buffer.isDirty()) return '(buffer matches disk — clean)';
  const lines = [];
  // Walk in CURRENT order so reordering is visible
  for (const seg of allSegmentsFlat(buffer.segments)) {
    const orig = buffer.originalText.get(seg.id);
    const cur = buffer.segmentText.get(seg.id);
    if (orig === undefined) {
      lines.push(`+ NEW segment ${seg.id} (${seg.name})`);
      lines.push(`  ${cur.slice(0, 200)}${cur.length > 200 ? '...' : ''}`);
    } else if (orig === '' && cur !== '') {
      lines.push(`+ INSERTED segment ${seg.id} (${seg.name})`);
      lines.push(`  ${cur.slice(0, 200)}${cur.length > 200 ? '...' : ''}`);
    } else if (orig !== cur) {
      lines.push(`~ CHANGED segment ${seg.id} (${seg.name})`);
      lines.push(`  - ${orig.slice(0, 200)}${orig.length > 200 ? '...' : ''}`);
      lines.push(`  + ${cur.slice(0, 200)}${cur.length > 200 ? '...' : ''}`);
    }
  }
  // Moves change order, not text, so the comparison above cannot see them.
  // Report each pending move from the edit history (position = index among
  // the parent's children, gaps included, as used in coordinates).
  const flat = allSegmentsFlat(buffer.segments);
  for (const e of (buffer.editStack || [])) {
    if (e.kind !== 'move' && e.kind !== 'nested_move') continue;
    const seg = flat.find((s) => s.id === e.segId);
    if (!seg) continue;
    let from, to;
    if (e.kind === 'nested_move') {
      const parent = flat.find((s) => s.id === e.parentId);
      from = e.prevChildIndex + 1;
      to = parent && parent.children ? parent.children.indexOf(seg) + 1 : '?';
    } else {
      from = e.prevPosition + 1;
      to = buffer.segments.indexOf(seg) + 1;
    }
    lines.push(`~ MOVED segment ${seg.id} (${seg.name}): position ${from} → ${to}`);
  }
  // Detect deleted segments (original IDs missing from current segments)
  const liveIds = new Set(flat.map(s => s.id));
  for (const [id, origText] of buffer.originalText) {
    if (origText === '') continue;
    if (!liveIds.has(id)) {
      lines.push(`- DELETED segment ${id}`);
      lines.push(`  ${origText.slice(0, 200)}${origText.length > 200 ? '...' : ''}`);
    }
  }
  return lines.join('\n') || '(no changes)';
}

async function opVerify(buffer, level) {
  const content = buffer.assembleText();
  const lvl = Number(level);
  let result;
  if (lvl === 1) result = await verifyL1(buffer.path, content, buffer.language);
  else if (lvl === 2) result = await verifyL2(buffer.path, content, buffer.language);
  else if (lvl === 3) result = await verifyL3(buffer.path, content, buffer.language);
  else return { error: `Invalid verify level: ${level}. Use 1, 2, or 3.` };

  if (result.ok) {
    buffer.verifyToken = {
      level: lvl,
      buffer_state_hash: bufferStateHash(buffer),
      timestamp: new Date().toISOString(),
    };
    result.token_issued = true;
  } else {
    result.token_issued = false;
  }
  return result;
}

async function opCommit(buffer) {
  if (!buffer.isDirty()) {
    dbWipePath(buffer.path);
    clearEditBuffer();
    return { committed: false, reason: 'no_changes', message: `Closed (no changes): ${buffer.path}` };
  }

  // CASCADE-BEFORE-WRITE. Commit owns verification — no manual pre-verify needed.
  // Levels are debugging flags, but L2 is a hard write floor. Run L2 (which
  // cascades L1->L2). If L2 fails, DENY the write and surface the errors. If L2
  // passes, attempt L3; the stored level is L3 if it passed, else L2.
  const _content = buffer.assembleText();
  const PLAINTEXT_LANGS = new Set(['text', 'plaintext', 'markdown', 'json']);
  const _l1Ceiling = PLAINTEXT_LANGS.has(buffer.language);

  let verifiedLevel;
  let l3ok = false, l3msgs = [];
  if (_l1Ceiling) {
    // L1 covers all applicable checks for these formats.
    const l1 = await verifyL1(buffer.path, _content, buffer.language);
    if (!l1.ok) {
      return {
        blocked: true, reason: 'verify_level_1_not_reached',
        message: 'Validation level 1 (syntax) not reached. Fix the errors and try again.',
        errors: l1.messages || [],
      };
    }
    verifiedLevel = 3;
  } else {
    const l2 = await verifyL2(buffer.path, _content, buffer.language);
    if (!l2.ok) {
      return {
        blocked: true, reason: 'verify_level_2_not_reached',
        message: (l2.messages || []).some(m => /^L1\b/.test(m) && !/OK$/.test(m))
          ? 'Commit blocked: the file does not parse (level 1 failed). Fix the errors and try again.'
          : 'Commit blocked: validation level 2 not reached. Fix the errors and try again.',
        errors: l2.messages || [],
      };
    }
    // L2 passed — attempt L3 (best-effort; failure just caps the stamp at L2).
    try {
      const l3 = await verifyL3(buffer.path, _content, buffer.language);
      l3ok = !!l3.ok; l3msgs = l3.messages || [];
    } catch (e) { l3msgs = [`L3 error: ${e.message}`]; }
    verifiedLevel = l3ok ? 3 : 2;

    // SPEC-GATHER rides the L3 attempt (pass or fail). Inventory the binaries/
    // servers this file mentions — resolved path + version — so we always know
    // what's actually installed/configured. Best-effort: never blocks commit.
    try {
      const refs = detectExternalRefs(_content, buffer.language);
      if (refs && refs.length) {
        const enriched = await gatherSpecs(refs);
        updateExternalSpecs(buffer.path, enriched);
      }
    } catch (e) { console.error(`[read_file] spec-gather error: ${e.message}`); }
  }
  buffer.verifyToken = { level: verifiedLevel, buffer_state_hash: bufferStateHash(buffer), timestamp: new Date().toISOString() };
  const finalText = buffer.assembleText();
  // Write to the REAL file: renaming over a symlink (sites-enabled/x ->
  // sites-available/x) would replace the link with a plain file. Keep the
  // original file mode too (a fresh temp file would drop e.g. +x on scripts).
  const writeTarget = await fs.realpath(buffer.path).catch(() => buffer.path);
  const dir = path.dirname(writeTarget);
  const tmpPath = path.join(dir, `.${path.basename(writeTarget)}.tmp.${process.pid}`);
  let privilegedWrite = null;
  try {
    const origMode = await fs.stat(writeTarget).then((s) => s.mode & 0o7777).catch(() => null);
    await fs.writeFile(tmpPath, finalText, 'utf8');
    if (origMode !== null) await fs.chmod(tmpPath, origMode);
    await fs.rename(tmpPath, writeTarget);
  } catch (e) {
    await fs.unlink(tmpPath).catch(() => {});
    throw e;
  }
  const editsApplied = buffer.editStack.length;
  // verifiedLevel computed by the cascade above.

  // STORAGE LAYER (H step 4): persist committed content + segment skeleton
  // into the architect store and append a version-history row. Done on EVERY
  // successful commit (disk bytes are the truth regardless of verify level).
  // Captured BEFORE buffers.delete since it reads buffer.segments. Best-effort:
  // a storage failure must never fail a commit that already hit disk.
  let storageResult = null;
  try {
    // Architect recomputes the skeleton from the committed bytes — the stored
    // truth is the architect's own parse of what hit disk, never the buffer's
    // claims (inserted segments carry kind='inserted' until this step names them).
    let segs = buffer.segments;
    try {
      const reseg = await workerSegmentFile(buffer.path, finalText, buffer.language,
        (segs, text) => aiTitleSegments(segs, text, { filePath: path.resolve(buffer.path), lang: buffer.language }));
      if (reseg && reseg.segments && reseg.segments.length) {
        // Same stable ids as every read gives for these bytes.
        segs = stabilizeSegmentIds(reseg.segments, buffer.path, finalText);
      }
    } catch (e) { console.error(`[read_file] commit re-segment failed, falling back to buffer view: ${e.message}`); }
    const segSummary = segs.map((s, i) => ({ n: i + 1, ...segmentToSummary(s) }));
    storageResult = storeFileContent(buffer.path, finalText, JSON.stringify(segSummary), {
      verifiedLevel,
      hasParseErrors: false,
      language: buffer.language || null,
    });
  } catch (err) {
    console.error(`[read_file] storeFileContent error: ${err.message}`);
  }

  // Fresh-per-file navigate: refresh this file's modules/methods rows from the
  // just-committed content (JS uses the shared parse; non-JS skipped). Best-effort.
  try {
    await reindexFile(buffer.path, finalText);   // every language: structure + imports + re-link
  } catch (err) {
    console.error(`[read_file] refreshFileModules error: ${err.message}`);
  }

  dbWipePath(buffer.path);
  clearEditBuffer();

  // Architect linkage: only L3 verify+commit promotes the file's status to
  // 'verified' and increments its version. Lower levels (L1/L2) leave the
  // status untouched — the file is on disk but not in a fully-trusted state.
  let projectStatusUpdate = null;
  try {
    if (verifiedLevel >= 3) {
      const r = markFileVerified(buffer.path, verifiedLevel);
      if (r) {
        projectStatusUpdate = {
          file: buffer.path,
          status: 'verified',
          version: r.current_version,
          previous_version: r.previous_version,
          verified_at_level: r.verified_at_level,
        };
      }
    } else {
      // L1/L2 commit: file changed but not L3-verified. Mark unverified.
      const r = markFileUnverified(buffer.path);
      if (r) projectStatusUpdate = { file: buffer.path, status: 'unverified',
                                     hint: 'Saved, but level 3 is incomplete. Fix the issues listed under check and save again to mark the file verified.' };
    }
  } catch (err) {
    console.error(`[read_file] architect-link write error: ${err.message}`);
  }

  // L3 failure never blocks the save (a new project's first files import
  // files that don't exist yet) — but it is reported, with the call that
  // lists exactly what is still unresolved.
  //
  // L3 results come in two kinds. Real problems the caller should fix: a local
  // import that leads nowhere, SQL that does not match a known schema. And
  // items that simply could not be checked here: external packages that are
  // not installed in this environment, or SQL whose database is chosen at
  // runtime. Only the first kind is presented as something to fix; the second
  // is summarised under not_checked, worded as information.
  const splitL3 = (msgs) => {
    const issues = [];
    let externalNotInstalled = 0, dbUnknown = 0;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      const imp = m.match(/^L3 import resolution: \d+ import\(s\) lead nowhere: ([\s\S]*)$/);
      if (imp) {
        const items = imp[1].split(/, (?=')/);
        const local = items.filter((it) => /^'[./]/.test(it) || !/not installed/.test(it));
        externalNotInstalled += items.length - local.length;
        if (local.length) issues.push(`L3 import resolution: ${local.length} local import(s) lead nowhere: ${local.join(', ')}`);
        continue;
      }
      if (/^L3 \w+ check: \d+ of \d+ failed verification:?$/.test(m)) continue;   // header; the details follow
      if (/no database inferred|database file does not exist at dynamic:/.test(m)) {
        dbUnknown += 1;
        if (/^\s+SQL:/.test(msgs[i + 1] || '')) i += 1;   // its SQL line goes with it
        continue;
      }
      issues.push(m);
    }
    const unchecked = [];
    if (externalNotInstalled) unchecked.push(`${externalNotInstalled} external package import(s) are not installed in this environment, so they could not be resolved here. No action needed.`);
    if (dbUnknown) unchecked.push(`${dbUnknown} SQL quer${dbUnknown === 1 ? 'y targets a database' : 'ies target databases'} chosen at runtime, so the schema could not be checked. No action needed.`);
    return { issues, unchecked };
  };
  const { issues: l3Issues, unchecked: l3Unchecked } = splitL3(l3msgs.filter(m => !/^L[12]\b/.test(m) && !/OK\b|resolve correctly|no DB references/.test(m)
    && !/^Note: file CAN still be committed/.test(m)));
  const check = buffer.language === 'markdown' && detectConfigFlavor(buffer.path, _content, buffer.language) === 'markdown'
    ? 'pass L3 (structured Markdown)'
    : _l1Ceiling
    ? 'pass L3 (all applicable checks)'
    : (verifiedLevel >= 3 ? 'pass L3'
      : (l3Issues.length ? 'saved — L3 incomplete' : 'saved — passed every check that could run here'));
  // Only real problems are listed as incomplete; items that could not be
  // checked here go under not_checked, and the status hint only asks for a fix
  // when there is something to fix.
  const statusUpdate = (projectStatusUpdate && projectStatusUpdate.status === 'unverified' && !l3Issues.length)
    ? { ...projectStatusUpdate, hint: 'Saved. Some items could not be checked in this environment (see not_checked); nothing needs fixing.' }
    : projectStatusUpdate;
  return {
    committed: true,
    check,
    ...(verifiedLevel < 3 && !_l1Ceiling && l3Issues.length ? {
      incomplete: l3Issues,
      see_what_is_missing: `read_file(path="${buffer.path}", trace=true)`,
    } : {}),
    ...(l3Unchecked.length ? { not_checked: l3Unchecked } : {}),
    path: buffer.path,
    bytes_written: finalText.length,
    edits_applied: editsApplied,
    verified_at_level: verifiedLevel,
    ...(storageResult && storageResult.stored ? { stored_version: storageResult.version_number ?? null } : {}),
    ...(statusUpdate ? { project_status_update: statusUpdate } : {}),
  };
}

function opDiscard(buffer) {
  const had = !!buffer;
  if (buffer) dbWipePath(buffer.path);
  // drop whichever slot this buffer occupies
  if (_pair().edit && buffer && _pair().edit.path === buffer.path) _pair().edit = null;
  if (_pair().read && buffer && _pair().read.path === buffer.path) _pair().read = null;
  return { discarded: had, path: buffer ? buffer.path : null };
}

function opStatus() {
  const slots = [_pair().read, _pair().edit].filter(Boolean);
  const summary = slots.map(b => ({
    path: b.path,
    language: b.language,
    dirty: b.isDirty(),
    edits: b.editStack.length,
    segments: b.segments.length,
    opened_at: b.openedAt.toISOString(),
    verify_token: b.verifyToken ? { level: b.verifyToken.level, at: b.verifyToken.timestamp } : null,
  }));
  return { open_buffers: summary, count: summary.length };
}



// ============================================================================
// TRACE VALIDATION WALK
// ============================================================================
// One-hop truth propagation: walk the traced file's direct connections in
// order (outgoing locals first, then incoming importers). Already-verified
// neighbors pass silently — they are simply part of the trace. The first
// unverified neighbor gets an L3 validation attempt on its disk bytes:
//   pass → marked verified in the architect, walk continues to the next
//   fail → marked unverified, errors reported, WALK STOPS at that file.
// The signal stops where verification stops.
async function traceValidateTargets(conn) {
  const targets = [];
  for (const it of (conn.outgoing?.items || [])) {
    if (!it.is_external && it.resolved_abs_path) targets.push(it.resolved_abs_path);
  }
  for (const it of (conn.incoming?.items || [])) {
    if (it.importer_abs_path) targets.push(it.importer_abs_path);
  }
  const seen = new Set();
  const report = [];
  let adb = null;
  try { adb = _openArchitectDbReadOnly(); } catch {}
  for (const p of targets) {
    if (seen.has(p)) continue;
    seen.add(p);
    let status = null;
    try {
      status = adb?.prepare('SELECT verification_status FROM files WHERE abs_path = ?').get(p)?.verification_status ?? null;
    } catch {}
    if (status === 'verified') continue; // verified neighbor: silent pass
    const entry = { file: p, previous_status: status || 'unknown' };
    let lang = null;
    try { lang = detectLanguage(p); } catch {}
    if (!lang) { entry.result = 'skipped_unsupported'; report.push(entry); continue; }
    let content;
    try {
      content = await fs.readFile(p, 'utf8');
    } catch (e) {
      entry.result = 'validation_failed';
      entry.errors = [`read error: ${e.message}`];
      entry.stopped_here = true;
      report.push(entry);
      break;
    }
    let ok = false, msgs = [];
    try {
      const l3 = await verifyL3(p, content, lang);
      ok = !!l3.ok; msgs = l3.messages || [];
    } catch (e) { msgs = [`L3 error: ${e.message}`]; }
    if (ok) {
      entry.result = 'validation_passed';
      entry.level = 3;
      try { markFileVerified(p, 3); } catch {}
      report.push(entry);
      // walk continues to the next target
    } else {
      entry.result = 'validation_failed';
      entry.errors = msgs;
      entry.stopped_here = true;
      try { markFileUnverified(p); } catch {}
      report.push(entry);
      break; // first failure stops the walk
    }
  }
  try { adb?.close?.(); } catch {}
  return report;
}


// ============================================================================
// READ-BEFORE-WRITE MARKS
// ============================================================================
// You cannot modify code you have not looked at. A segment read displays the
// code and records its address here (plus every nested address it displayed).
// Any successful edit or commit wipes the marks for that path — the buffer
// changed, so every previously-displayed view is stale and must be re-read.
const _readMarks = new Map(); // path -> Set<address>

function markRead(path, address, tree) {
  let set = _readMarks.get(path);
  if (!set) { set = new Set(); _readMarks.set(path, set); }
  set.add(String(address));
  const walk = (nodes) => {
    for (const n of (nodes || [])) {
      set.add(String(n.address));
      if (n.children) walk(n.children);
    }
  };
  if (tree) walk(tree);
}

function clearReadMarks(path) {
  _readMarks.delete(path);
}

// A target address is covered only if it was displayed directly. Reading a
// container shows its opening line(s) and a child map, never the children's
// code, so a read parent does NOT unlock its children: each must be read itself.
function isRead(path, address) {
  const set = _readMarks.get(path);
  if (!set) return false;
  return set.has(String(address).trim());
}

// Build the rejection: show the code the caller was about to modify, so a
// wrong target is unmissable at the moment of refusal.
function unreadTargetError(buffer, address, verb) {
  const seg = buffer.findSegment(address);
  const preview = seg
    ? (buffer.segmentText.get(seg.id) || '').slice(0, 300)
    : null;
  return {
    error: `unread target: segment ${address} has not been displayed in the current buffer state — read it first (segment: "${address}"), then ${verb}`,
    target: seg ? { address: String(address), id: seg.id, kind: seg.kind, name: seg.name, preview } : { address: String(address), exists: false },
  };
}

// ============================================================================
// VALIDATION QUEUE
// ============================================================================
// Levels, stored in files.verified_at_level (the single source of truth):
//   1 = not validated yet, or failed syntax / native compiler check (the reason
//       is stored); a fresh write_file file starts here
//   2 = passed L1 + L2 (syntax, native compiler / checker, config checker)
//   3 = level 2 and its project links resolve (no real L3 problems; packages
//       that are not installed here and SQL against a database chosen at
//       runtime count as "not checked", not as problems)
// A scan links the files; this queue then validates every code file that has
// no level yet, ONE file at a time, smallest first, with the same checks a
// save runs, and stores the result in the architect so trace and the maps read
// it instead of checking again. No memory cap yet: per-file time is stored in
// file_checks so the cost (C compiles especially) can be measured and tuned.
// Per sandbox (key: lib/work_pool.js workKey): its validation queue is running,
// and a new run was asked for while it ran (picked up before it stops).
const _validationRunning = new Set();
const _validationAgain = new Set();
// Lets the large-file indexer wait, so a sandbox never runs two heavy jobs at
// once. Per sandbox: the key of the current call unless one is given.
export function isValidationRunning(key) {
  return _validationRunning.has(key || globalThis.__sandboxCtx?.getStore?.()?.slotDir || process.env.MASTER_ARCHITECT_DB || 'default');
}

function ensureFileChecks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS file_checks (
    abs_path    TEXT PRIMARY KEY,
    level       INTEGER NOT NULL,
    problems    TEXT,
    not_checked TEXT,
    ms          INTEGER,
    checked_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}

// Split L3 messages into real problems and items that could not be checked here.
function splitL3Messages(msgs) {
  const issues = [];
  let externalNotInstalled = 0, dbUnknown = 0;
  const list = (msgs || []).filter((m) => !/^L[12]\b/.test(m) && !/OK\b|resolve correctly|no DB references/.test(m)
    && !/^Note: file CAN still be committed/.test(m));
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const imp = m.match(/^L3 import resolution: \d+ import\(s\) lead nowhere: ([\s\S]*)$/);
    if (imp) {
      const items = imp[1].split(/, (?=')/);
      const local = items.filter((it) => /^'[./]/.test(it) || !/not installed/.test(it));
      externalNotInstalled += items.length - local.length;
      if (local.length) issues.push(`L3 import resolution: ${local.length} local import(s) lead nowhere: ${local.join(', ')}`);
      continue;
    }
    if (/^L3 \w+ check: \d+ of \d+ failed verification:?$/.test(m)) continue;
    if (/no database inferred|database file does not exist at dynamic:/.test(m)) {
      dbUnknown += 1;
      if (/^\s+SQL:/.test(list[i + 1] || '')) i += 1;
      continue;
    }
    issues.push(m);
  }
  const unchecked = [];
  if (externalNotInstalled) unchecked.push(`${externalNotInstalled} external package import(s) not installed here`);
  if (dbUnknown) unchecked.push(`${dbUnknown} SQL quer${dbUnknown === 1 ? 'y' : 'ies'} against a database chosen at runtime`);
  return { issues, unchecked };
}

function recordFileLevel(db, absPath, level, problems, unchecked, ms) {
  if (level > 0) {
    db.prepare(`UPDATE files SET verified_at_level = ?, verification_status = ?, verified_at = datetime('now')
                WHERE abs_path = ?`).run(level, level >= 2 ? 'verified' : 'unverified', absPath);
  }
  db.prepare(`INSERT INTO file_checks (abs_path, level, problems, not_checked, ms) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(abs_path) DO UPDATE SET level = excluded.level, problems = excluded.problems,
                not_checked = excluded.not_checked, ms = excluded.ms, checked_at = datetime('now')`)
    .run(absPath, level, problems.length ? JSON.stringify(problems) : null,
         unchecked.length ? JSON.stringify(unchecked) : null, ms);
}

// The checks of ONE file (L1 -> L2 -> L3), exactly as a save runs them. Called
// inside a validation child process (validate_child.js), never in the server.
// Returns { level, problems, unchecked }.
export async function validateOneFile(absPath, lang) {
  let level = 1, problems = [], unchecked = [];
  if (!lang) return { level: 0, problems, unchecked };
  try {
    const content = await fs.readFile(absPath, 'utf8');
    const l2 = await verifyL2(absPath, content, lang);
    if (!l2.ok) {
      problems = (l2.messages || []).filter((m) => !/: OK\b|no linter configured|no native check/.test(m)).slice(0, 3);
    } else {
      level = 2;
      const l3 = await verifyL3(absPath, content, lang);
      const split = splitL3Messages(l3.messages);
      unchecked = split.unchecked;
      if (l3.ok || split.issues.length === 0) level = 3;
      else problems = split.issues.slice(0, 5);
    }
  } catch (e) {
    problems = [`check failed: ${e.message}`];
  }
  return { level, problems, unchecked };
}

// Runs validateOneFile in its own short-lived process: whatever the checks
// allocate (tree-sitter trees are native memory the server would otherwise
// keep) goes back to the operating system when it exits. The server only
// keeps the small result.
function validateInChild(absPath, lang, architectDb) {
  return new Promise(async (resolve) => {
    const { execFile } = await import('node:child_process');
    const childScript = path.join(_READ_FILE_DIR, 'validate_child.js');
    execFile(process.execPath, ['--expose-gc', childScript, absPath, lang],
      {
        env: { ...process.env, MASTER_ARCHITECT_DB: architectDb, VALIDATE_CHILD: '1' },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 60 * 60 * 1000,
      },
      (err, stdout) => {
        const line = String(stdout || '').trim().split('\n').pop();
        try { return resolve(JSON.parse(line)); } catch { /* no usable result */ }
        const why = err
          ? (err.killed || err.signal ? `the check process was stopped (${err.signal || 'time limit'})` : String(err.message).split('\n')[0])
          : 'the check returned no result';
        resolve({ level: 1, problems: [`check failed: ${why}`], unchecked: [] });
      });
  });
}

export async function runValidationQueue() {
  // One queue per sandbox; each file takes a permit from the shared pool
  // (lib/work_pool.js: at most WORK_POOL_SIZE heavy jobs server-wide, never
  // two at once in one sandbox). A call while this sandbox's queue runs is
  // remembered and picked up before the queue stops, so no file is missed.
  const { withWorker, workKey } = await import('./lib/work_pool.js');
  const key = workKey();
  if (_validationRunning.has(key)) { _validationAgain.add(key); return; }
  _validationRunning.add(key);
  // Sandbox: tell the watchdog this slot has work running, so it is not
  // expired as idle while files are being checked.
  const busySlot = globalThis.__sandboxCtx?.getStore?.()?.slotDir || null;
  globalThis.__sandboxBusy?.begin(busySlot);
  try {
    const { getDb, dbPath } = await import('./lib/db.js');
    const db = getDb();
    const architectDb = globalThis.__sandboxCtx?.getStore?.()?.architectDb || dbPath();
    ensureFileChecks(db);
    const hasLargeQueue = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'large_index_queue'").get();
    const nextJob = db.prepare(`SELECT f.abs_path FROM files f
      WHERE f.category = 'supported' AND f.present_on_disk = 1 AND f.verified_at_level IS NULL
        AND f.abs_path NOT IN (SELECT abs_path FROM file_checks)
        ${hasLargeQueue ? "AND f.abs_path NOT IN (SELECT abs_path FROM large_index_queue WHERE status IN ('queued', 'indexing'))" : ''}
      ORDER BY f.byte_size, f.abs_path LIMIT 1`);
    for (;;) {
      _validationAgain.delete(key);
      const job = nextJob.get();
      if (!job) {
        if (_validationAgain.has(key)) continue;   // asked again meanwhile: look once more
        break;
      }
      const t0 = Date.now();
      const lang = detectLanguage(job.abs_path);
      const r = lang
        ? await withWorker(key, () => validateInChild(job.abs_path, lang, architectDb))
        : { level: 0, problems: [], unchecked: [] };
      try {
        recordFileLevel(db, job.abs_path, r.level ?? 1, r.problems || [], r.unchecked || [], Date.now() - t0);
      } catch (e) {
        console.error(`[validate] could not store the result for ${job.abs_path}: ${e.message}`);
        break;   // never loop on the same file
      }
      await new Promise((res) => setTimeout(res, 20));
    }
  } catch (e) {
    console.error(`[validate] ${e.message}`);
  } finally {
    globalThis.__sandboxBusy?.end(busySlot);
    _validationRunning.delete(key);
    _validationAgain.delete(key);
  }
}
// =============================================================================
// MCP TOOL EXPORT
// =============================================================================

export default {
  name: 'read_file',
  description: 'Read anything, and edit it safely. read_file() lists your projects. path=<project name or folder>: its structure only, no code: folders and files with coordinates (letters = location, e.g. "d.a.f"); over ~3000 tokens it asks for search. A folder not scanned yet is scanned first. path=<project> with segment="<file coordinate>" gives that file map (one line per segment); segment="<file coordinate>.<segment>" (e.g. "d.a.f.31.17") gives that code in one call. path=<file> works the same with plain segment numbers. Editing: read as much as you like, but only one edit is active at a time, on purpose for safety and quality: one edit (replace/insert/delete/move/paste/comment_out/uncomment), then commit, undo or discard it before the next; you can only change segments displayed since the last change. commit checks before writing: a syntax error (L1) or a failing config checker (L2) blocks the save; imports that lead nowhere or SQL that does not match the schema (L3) still save but are listed. trace=true: what a file connects to, or a project data-flow map.',
  schema: {
    path: z.string().optional().describe('A project name, a folder, or a file. Omit to list your projects.'),
    segment: z.string().optional().describe('In a file: a segment number ("31" or "31.17"). In a project: a coordinate, a file ("d.a.f") or a file plus segment ("d.a.f.31.17"). Reading a segment unlocks it for editing.'),
    trace: z.union([z.boolean(), z.string()]).optional().describe('true on a file: its imports in and out, databases and external servers, and any imports that lead nowhere right now. true on a project: its data-flow map.'),
    replace: z.string().optional().describe('Address of segment to replace (used with content). Target must have been read in the current buffer state.'),
    content: z.string().optional().describe('New text for replace.'),
    delete: z.array(z.string()).optional().describe('List of segment addresses to remove. Each target must have been read in the current buffer state.'),
    insert: z.object({
      between: z.array(z.string()).length(2).describe('[A, B] segment addresses (must be adjacent; use "start" or "end" for boundaries).'),
      content: z.string(),
    }).optional().describe('Insert a new segment in the gap between two existing segments.'),
    move: z.object({
      seg: z.string().describe('Address of the segment to move. Must have been read in the current buffer state.'),
      after: z.string().optional().describe('Place seg right after this anchor (or "start" for top of file).'),
      before: z.string().optional().describe('Place seg right before this anchor (or "end" for bottom).'),
    }).optional().describe('Reorder a top-level segment.'),
    comment_out: z.string().optional().describe('Comment out a segment with the language line-comment marker (Python #, JavaScript/TypeScript //; other languages not supported). Debugging aid. Target must have been read in the current buffer state.'),
    uncomment: z.string().optional().describe('Strip line-comment markers from a previously commented segment. Target must have been read in the current buffer state.'),
    undo: z.union([z.boolean(), z.string()]).optional().describe('true=last edit, "all"=full revert, "<address|segId>"=revert that segment. Structural ops (insert/delete/move) require LIFO undo.'),
    diff: z.boolean().optional().describe('Show changes vs disk.'),
    // (verify happens inside commit)
    commit: z.boolean().optional().describe('Save the edit. Checks first: an L1 syntax or L2 config failure blocks the save; L3 issues (imports, SQL) save but are reported.'),
    discard: z.boolean().optional().describe('Drop buffer, no disk change.'),
    paste: z.object({
      from: z.string().optional().describe('Read-buffer segment address to copy (omit or "all" for whole file).'),
      to: z.string().describe('Edit-buffer segment address to overwrite with the copied text. Must have been read in the current buffer state.'),
    }).optional().describe('Clipboard paste: copy verbatim from the read buffer into an edit-target segment.'),
    search: z.string().optional().describe('Filter by name. On a project: files and folders whose path matches. On a file: segments whose name matches.'),
    full_skeleton: z.boolean().optional().describe('Show the whole skeleton even when it is very large (above ~3000 tokens the skeleton is not dumped; use search or this flag).'),
    action: z.enum(['status']).optional().describe('Tool-level action: "status" lists open buffers.'),
  },
  async handler(args, _ctx) {
    try {
      if (args.action === 'status') return wrap(opStatus());

      // ── Projects: read_file is the single door ──────────────────────────
      // no path → project list; project name/folder → structure (no code);
      // coordinate → file skeleton or segment; unscanned folder → scan first.
      if (!args.path) return wrap(listProjectsView());
      const target = resolveProjectTarget(args.path);
      if (target) {
        const view = (project, subRel) => projectStructure(project,
          { search: args.search || null, full: !!args.full_skeleton, subRel });
        if (target.kind === 'unscanned_dir') {
          const s = await scanForView(target.dir, _ctx?.touch);
          if (!s.scanned) return wrap(s);
          const again = resolveProjectTarget(target.dir);
          if (!again || again.kind !== 'project') {
            return wrap({ scanned: true, note: 'scan finished but produced no project', files_total: s.result?.files_total ?? null });
          }
          return wrap({ scanned_now: true, ...view(again.project, again.subRel) });
        }
        const { project } = target;
        // Scanned before letter coordinates (files were numbered)? Rescan once.
        if (needsLetterRescan(project)) {
          const s = await scanForView(project.root_path, _ctx?.touch);
          if (!s.scanned) return wrap({ ...s, note: 'Updating this project to letter coordinates (one-time rescan).' });
        }
        const wantsTrace = args.trace !== undefined && args.trace !== false && args.trace !== 'false';
        if (args.segment === undefined) {
          return wrap(wantsTrace ? projectDataFlow(project) : view(project, target.subRel));
        }
        const c = resolveCoordinate(project, args.segment);
        if (!c) {
          return wrap({ error: `nothing at coordinate ${args.segment} in project '${project.name}'`,
                        next: `read_file(path="${project.name}") lists the coordinates` });
        }
        if (c.kind === 'folder') return wrap(view(project, c.subRel));
        // A file (+ optional segment): continue as an ordinary read of that file.
        args = { ...args, path: c.absPath };
        if (c.segment) args.segment = c.segment; else delete args.segment;
      }
      if (!existsSync(args.path) && !args.discard) {
        return wrap({ error: `No file, folder or project named ${args.path}`, next: 'read_file() lists your projects' });
      }

      if (args.discard) {
        clearReadMarks(args.path);
        const buf = bufferForPath(args.path);
        if (!buf) {
          dbWipePath(args.path);
          return wrap({ discarded: false, message: 'no open buffer' });
        }
        return wrap(opDiscard(buf));
      }

      // TRACE: signal-flow query, fronted by read_file. The architect is an
      // engine module — the model hands over a path, the engine resolves the
      // project and address internally. No project_id bookkeeping in the model.
      // MCP transports may deliver booleans as strings, so normalize first:
      // true/"true"/"1" = file-level trace; any other string = segment address.
      if (args.trace !== undefined && args.trace !== false && args.trace !== 'false') {
        const traceSeg = (args.trace === true || args.trace === 'true' || args.trace === '1')
          ? null
          : String(args.trace);
        const proj = getProjectForFile(args.path);
        if (!proj || proj.match === 'none') {
          return wrap({
            trace: false,
            error: 'no signal map: file is not part of any scanned project — the architect has not ingested it yet',
            path: args.path,
          });
        }
        if (proj.match !== 'exact_file' || !proj.file_address) {
          return wrap({
            trace: false,
            error: `no signal map: file is inside project '${proj.project_name}' but not yet indexed — re-scan the project first`,
            path: args.path,
          });
        }
        const conn = getConnections(proj.project_id, proj.file_address);
        const out = {
          trace: true,
          path: args.path,
          project: proj.project_name,
          ...conn,
        };
        // Live check of the file as it is on disk (the index above can lag
        // behind the last save): which imports lead nowhere right now.
        try {
          const live = await checkImportsInContent(args.path, readFileSync(args.path, 'utf8'),
            matchProjectRoot(path.resolve(args.path))?.root_path || null);
          out.imports_leading_nowhere = live.unresolved;
          if (live.note) out.imports_note = live.note;
        } catch (e) { out.imports_note = `live import check failed: ${e.message}`; }
        // Validation walk: one hop over direct connections, in order.
        // Verified neighbors pass silently; unverified ones get an L3 attempt;
        // the first failure stops the walk (and says so).
        const walk = await traceValidateTargets(conn);
        if (walk.length) out.targets_validated = walk;
        if (traceSeg !== null) {
          out.granularity = 'file';
          out.note = `segment-level trace not yet available — showing file-level signal flow (requested segment: ${traceSeg})`;
        }
        return wrap(out);
      }

      // ONE-EDIT-PER-TRANSACTION GUARD: the buffer may hold at most one
      // uncommitted edit. A second edit verb is rejected until the pending
      // change passes through verify+commit (advancing the architect's source
      // of truth), or is undone/discarded. Unverified changes never stack and
      // never leak into the source of truth.
      const txGuard = (buffer) => {
        if (buffer.editStack && buffer.editStack.length > 0) {
          return {
            error: 'an edit is waiting: commit, undo or discard it before the next edit',
            edits_pending: buffer.editStack.length,
            dirty: true,
          };
        }
        return null;
      };

      // READ-BEFORE-WRITE GUARD: destructive verbs must target a segment whose
      // code was displayed since the last change to this path. The rejection
      // shows the code at the target address so a wrong target is unmissable.
      const rbwGuard = (buffer, addresses, verb) => {
        for (const addr of addresses) {
          if (!isRead(args.path, addr)) return unreadTargetError(buffer, addr, verb);
        }
        return null;
      };

      // v4 PASTE: copy a segment (or whole contents) from the READ buffer into
      // a segment of the EDIT buffer, verbatim. Accurate code reuse without
      // re-inference. Requires the read buffer loaded (the source) and names
      // the destination segment in the edit buffer.
      if (args.paste !== undefined) {
        if (!_pair().read) return wrap({ error: 'paste needs a read buffer — open the source file with read=true first' });
        const eb = await getEditBuffer(args.path);
        const guarded = txGuard(eb);
        if (guarded) return wrap(guarded);
        const srcAddr = args.paste.from;   // read-buffer segment address (optional: whole file)
        const dstAddr = args.paste.to;     // edit-buffer segment address
        if (dstAddr === undefined) return wrap({ error: 'paste requires { from, to }: to = destination segment in the edit target' });
        const rbw = rbwGuard(eb, [dstAddr], 'paste');
        if (rbw) return wrap(rbw);
        let srcText;
        if (srcAddr === undefined || srcAddr === 'all') {
          srcText = _pair().read.assembleText();
        } else {
          const ss = _pair().read.findSegment(srcAddr);
          if (!ss) return wrap({ error: `paste source segment not found in read buffer: ${srcAddr}` });
          srcText = _pair().read.segmentText.get(ss.id);
          if (srcText === undefined) srcText = _pair().read.originalText.get(ss.id);
        }
        clearReadMarks(args.path);
        return wrap(opReplace(eb, dstAddr, srcText));
      }

      // ROUTING: reads use the READ buffer (opt-in, always fresh, readonly).
      // Everything that mutates / verifies / commits uses the EDIT buffer.
      const wantsEdit = args.commit || args.diff || args.verify !== undefined ||
        args.undo !== undefined || args.insert || args.move ||
        args.comment_out !== undefined || args.uncomment !== undefined ||
        args.delete || args.replace !== undefined || args.replace_block !== undefined;

      if (wantsEdit) {
        const buffer = await getEditBuffer(args.path);

        // Transaction-control verbs: always allowed on a dirty buffer.
        if (args.commit) {
          clearReadMarks(args.path); // disk advances: every displayed view is stale
          return wrap(await opCommit(buffer));
        }
        if (args.diff)                return wrap(opDiff(buffer));
        if (args.verify !== undefined) return wrap(await opVerify(buffer, args.verify));
        if (args.undo !== undefined) {
          clearReadMarks(args.path); // buffer reshaped: re-read before touching
          return await wrapMutate(opUndo(buffer, args.undo), buffer);
        }

        // Edit verbs: blocked while a transaction is open.
        const guarded = txGuard(buffer);
        if (guarded) return wrap(guarded);

        if (args.insert) {
          const [a, b] = args.insert.between;
          clearReadMarks(args.path); // numbering shifts after a structural op
          return await wrapMutate(opInsert(buffer, a, b, args.insert.content), buffer);
        }
        if (args.move) {
          const rbw = rbwGuard(buffer, [args.move.seg], 'move');
          if (rbw) return wrap(rbw);
          clearReadMarks(args.path);
          return await wrapMutate(opMove(buffer, args.move.seg, { after: args.move.after, before: args.move.before }), buffer);
        }
        if (args.comment_out !== undefined) {
          const rbw = rbwGuard(buffer, [args.comment_out], 'comment_out');
          if (rbw) return wrap(rbw);
          clearReadMarks(args.path);
          return wrap(opCommentOut(buffer, args.comment_out));
        }
        if (args.uncomment !== undefined) {
          const rbw = rbwGuard(buffer, [args.uncomment], 'uncomment');
          if (rbw) return wrap(rbw);
          clearReadMarks(args.path);
          return wrap(opUncomment(buffer, args.uncomment));
        }
        if (args.delete) {
          const rbw = rbwGuard(buffer, args.delete, 'delete');
          if (rbw) return wrap(rbw);
          clearReadMarks(args.path);
          return await wrapMutate(opDelete(buffer, args.delete), buffer);
        }
        if (args.replace_block !== undefined) {
          if (args.content === undefined) return wrap({ error: 'replace_block requires content' });
          const rbw = rbwGuard(buffer, [args.replace_block], 'replace');
          if (rbw) return wrap(rbw);
          clearReadMarks(args.path);
          return await wrapMutate(opReplaceBlock(buffer, args.replace_block, args.replace_block_next, args.content), buffer);
        }
        if (args.replace !== undefined) {
          if (args.content === undefined) return wrap({ error: 'replace requires content' });
          const rbw = rbwGuard(buffer, [args.replace], 'replace');
          if (rbw) return wrap(rbw);
          clearReadMarks(args.path);
          return wrap(opReplace(buffer, args.replace, args.content));
        }
      }

      // READ path: opt-in read buffer (always disk-fresh, readonly).
      const rbuf = await getReadBuffer(args.path);
      if (args.segment !== undefined) {
        const res = opReadSegment(rbuf, args.segment);
        // Displaying code unlocks it: mark this address (and every nested
        // address whose code the response shows) as read for this path.
        if (!res.error) markRead(args.path, args.segment, res.tree);
        return wrap(res);
      }
      return wrap(await opSkeleton(rbuf, { search: args.search || null, fullSkeleton: !!args.full_skeleton }));
    } catch (e) {
      return wrap({ error: `${e.message}`, stack: e.stack ? e.stack.split('\n').slice(0, 4).join('\n') : undefined });
    }
  },
};

function wrap(obj) {
  return { content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] };
}

// Mutations report only their own receipt — no skeleton, no file dump.
// Fresh structure comes from an explicit reopen (default skeleton read),
// which is the only honest view anyway: addresses shift after structural
// ops, so navigation must restart from a fresh read, not a stale merge.
async function wrapMutate(opResult, _buffer) {
  return wrap(opResult);
}


// Sandbox: forget a wiped slot's buffers, read marks and edit history handle.
(globalThis.__sandboxForgetHooks ||= []).push((slotDir) => {
  const under = (p) => p === slotDir || p.startsWith(slotDir + '/');
  _bufferPairs.delete(slotDir);
  for (const k of [..._readMarks.keys()]) if (under(k)) _readMarks.delete(k);
  for (const [d, h] of _editDbs) if (under(d)) { try { h.close(); } catch {} _editDbs.delete(d); }
});
