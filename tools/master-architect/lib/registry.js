/**
 * Language registry — extension → parser dispatcher with lazy loading.
 *
 * Loaded once. Parser modules loaded on-demand the first time a file of
 * that language is encountered.
 *
 * Files fall into four categories based on their extension:
 *   supported    → parser exists, file gets numeric address, full analysis
 *   coming_soon  → recognised code language, no parser yet, letter address
 *   opaque       → recognised but inanalysable (binary / asset / doc), letter address
 *   unrecognized → not in registry, no address, skipped from skeleton
 *
 * Directory ignoring works at three levels:
 *   1. Literal name match (`node_modules`, `.git`)
 *   2. Pattern match (`^\.venv.*$` catches `.venv`, `.venv-shopbot`, etc.)
 *   3. Marker file presence (e.g., a directory containing `pyvenv.cfg` is a venv)
 */

import { readFileSync, existsSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { cHeaderLanguage } from './c_header.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PATH = path.join(__dirname, '_languages.json');

let _registry = null;
const _parserCache = new Map();

function loadRegistry() {
  if (_registry) return _registry;
  const raw = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8'));

  const byExt = {};
  for (const [key, val] of Object.entries(raw)) {
    if (key.startsWith('_')) continue;
    byExt[key.toLowerCase()] = val;
  }

  _registry = {
    byExt,
    ignoredDirs:        new Set(raw._ignored_dirs || []),
    ignoredDirPatterns: (raw._ignored_dir_patterns || []).map(p => new RegExp(p)),
    ignoredDirMarkers:  raw._ignored_dir_markers || [],
    ignoredFiles:       new Set(raw._ignored_files || []),
  };
  return _registry;
}

// Files known by their name, whatever their extension: build files are code, not text documents, so they are
// never segmented as prose or sent to the embedder (CMakeLists.txt would otherwise be ".txt" = plain text).
const BY_NAME = {
  'cmakelists.txt': { language: 'cmake' },
};
export function knownByName(filePath) {
  const norm = String(filePath).replace(/\\/g, '/');
  return BY_NAME[norm.slice(norm.lastIndexOf('/') + 1).toLowerCase()] || null;
}

export function detectLanguage(filePath, content) {
  const reg = loadRegistry();
  // Location-based nginx detection FIRST. nginx vhosts in sites-enabled/
  // sites-available/ conf.d/ are conventionally extensionless (e.g. "mcp2"),
  // so extension lookup misses them. Any file directly under one of those
  // directories — or named nginx.conf — is treated as nginx config regardless
  // of extension. Path separators are normalized so this works on the dir
  // component whether filePath is a full path or just a name.
  const norm = String(filePath).replace(/\\/g, '/');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  const parentDir = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
  const parentName = parentDir.slice(parentDir.lastIndexOf('/') + 1);
  const NGINX_DIRS = new Set(['sites-enabled', 'sites-available', 'conf.d']);
  if (base === 'nginx.conf' || NGINX_DIRS.has(parentName)) {
    return { kind: 'supported', language: 'nginx', parserFile: 'nginx.js' };
  }
  const named = knownByName(filePath);
  if (named) return { kind: 'opaque', language: named.language, isBinary: false };

  const ext = path.extname(filePath).toLowerCase();
  // .h: C or C++ by content (lib/c_header.js); content optional, read from disk otherwise
  if (ext === '.h' && cHeaderLanguage(filePath, content) === 'cpp') {
    const cppEntry = reg.byExt['.hpp'];
    if (cppEntry && cppEntry.parser) return { kind: 'supported', language: cppEntry.language, parserFile: cppEntry.parser };
  }
  const entry = reg.byExt[ext];
  if (!entry) return { kind: 'unrecognized' };

  if (entry.parser) {
    return { kind: 'supported', language: entry.language, parserFile: entry.parser };
  }
  if (entry.opaque) {
    return { kind: 'opaque', language: entry.language, isBinary: !!entry.binary };
  }
  if (entry.comingSoon) {
    return { kind: 'coming_soon', language: entry.language };
  }
  return { kind: 'unrecognized' };
}

/**
 * Should this directory be skipped during a project scan?
 * Three checks:
 *   1. Literal name match
 *   2. Pattern match against directory name
 *   3. Marker-file presence (e.g., pyvenv.cfg → it's a venv even if name is custom)
 *
 * @param {string} dirName  - basename of the directory
 * @param {string} dirPath  - absolute path (used for marker file check; pass null to skip)
 */
export function isIgnoredDir(dirName, dirPath = null) {
  const reg = loadRegistry();
  if (reg.ignoredDirs.has(dirName)) return true;
  for (const pat of reg.ignoredDirPatterns) {
    if (pat.test(dirName)) return true;
  }
  if (dirPath) {
    for (const marker of reg.ignoredDirMarkers) {
      if (existsSync(path.join(dirPath, marker))) return true;
    }
  }
  return false;
}

// ── Python virtual environments ─────────────────────────────────────────────
// A venv's own machinery, skipped when the folder holding it is a venv root
// (has pyvenv.cfg). Recognised by content, not just name, so a project's own
// lib/ or bin/ code at a venv root is still scanned.
function _hasEntry(dir, test) {
  try { return readdirSync(dir).some(test); } catch { return false; }
}
export function isVenvInternal(dirName, parentAbsDir) {
  if (!existsSync(path.join(parentAbsDir, 'pyvenv.cfg'))) return false;
  const abs = path.join(parentAbsDir, dirName);
  switch (dirName) {
    case 'bin': case 'Scripts':
      return _hasEntry(abs, n => n === 'activate' || n === 'activate.bat' || n === 'Activate.ps1');
    case 'lib': case 'lib64': case 'Lib':
      return _hasEntry(abs, n => /^python\d/.test(n) || n === 'site-packages');
    case 'include': case 'Include': case 'share': case 'local':
      return true;
    default:
      return false;
  }
}

// Nearest venv folder at or above `dir` (the folder holding pyvenv.cfg), or
// null. Never looks above `ceiling` (in the sandbox: the user's slot).
export function venvRootFor(dir, ceiling = null) {
  let d = path.resolve(dir);
  const stop = ceiling ? path.resolve(ceiling) : null;
  for (let i = 0; i < 64; i++) {
    if (existsSync(path.join(d, 'pyvenv.cfg'))) return d;
    if (stop && d === stop) return null;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

// In the sandbox, the ceiling for venvRootFor is the caller's slot.
export function sandboxCeiling() {
  return globalThis.__sandboxCtx?.getStore?.()?.slotDir || null;
}

export function isIgnoredFile(fileName) {
  return loadRegistry().ignoredFiles.has(fileName);
}

export async function getParser(language, parserFile) {
  if (_parserCache.has(language)) return _parserCache.get(language);
  try {
    const mod = await import(path.join(__dirname, 'parsers', parserFile));
    _parserCache.set(language, mod.default);
    return mod.default;
  } catch (err) {
    console.error(`[registry] Failed to load parser for ${language}: ${err.message}`);
    _parserCache.set(language, null);
    return null;
  }
}

export function listLanguages() {
  const reg = loadRegistry();
  const seen = new Map();
  for (const [ext, entry] of Object.entries(reg.byExt)) {
    if (!seen.has(entry.language)) {
      let status = 'unknown';
      if (entry.parser)         status = 'supported';
      else if (entry.opaque)    status = entry.binary ? 'opaque_binary' : 'opaque_text';
      else if (entry.comingSoon) status = 'coming_soon';
      seen.set(entry.language, { language: entry.language, status, extensions: [] });
    }
    seen.get(entry.language).extensions.push(ext);
  }
  return [...seen.values()].sort((a, b) => a.language.localeCompare(b.language));
}
