// ── Two-call editing for read_file ──────────────────────────────────────────
// Step 1, a read of one segment: the answer carries the edit options (the coordinate is the handle) plus the actions
// that fit that segment (edit.options) and a ready example call.
// Step 2: read_file(edit=<token>, action=<option>, content=<code>) does exactly
// one edit. The wrapper reads the segment itself first (that unlocks it in the
// engine within the same request), re-indents the content, and hands the edit
// to the normal read_file handler, which checks and saves it.
//
// The token holds where the segment is plus a hash of the file as it was read.
// Any save changes the file, so every token of that file is spent by it: one
// edit, then a fresh read. No server-side state, so parallel calls and new
// turns cannot break it.
//
// Every wrong call gets a clear error with a correct example call. The old
// address-based edit parameters stay in the schema only as stubs, because the
// SDK drops unknown keys: without the stubs, a stray delete=[...] would quietly
// turn into a plain read instead of reaching the error below.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { resolveProjectTarget, resolveCoordinate } from '../../tools/master-architect/lib/project_view.js';

const OLD_EDIT_KEYS = ['replace', 'insert', 'delete', 'move', 'paste', 'deactivate', 'activate', 'comment_out', 'uncomment'];

const OLD_TO_ACTION = {
  replace: 'replace', insert: 'insert_after', delete: 'delete', move: 'move_after', paste: 'paste',
  deactivate: 'deactivate', comment_out: 'deactivate', activate: 'activate', uncomment: 'activate',
};
const EDIT_ACTIONS = ['replace', 'insert_before', 'insert_after', 'delete', 'deactivate', 'activate', 'move_after', 'move_before', 'paste'];
const NEEDS_CONTENT = new Set(['replace', 'insert_before', 'insert_after']);
const REPEAT_LIMIT = 3;

const parse = (res) => { try { return JSON.parse(res?.content?.[0]?.text); } catch { return null; } };
const wrap = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const q = (s) => JSON.stringify(String(s));
const fileHash = (abs) => createHash('sha1').update(fs.readFileSync(abs)).digest('hex').slice(0, 12);

// Example calls, ready to copy.
const exEdit = (handle, action, project) =>
  `read_file(${project ? `path=${q(project)}, ` : ''}edit=${q(handle)}, action=${q(action)}${NEEDS_CONTENT.has(action) ? ', content="<new code>"' : ''}${action.startsWith('move_') ? ', to="<address>"' : ''}${action === 'paste' ? ', from="<address>"' : ''})`;
const exRead = (p, seg) => `read_file(path=${q(p)}, segment=${q(seg)})`;
const exOpen = (p, c) => `read_file(path=${q(p)}, edit=${q(c)})`;

// A segment list may arrive as one string: '["e.f.17.15","e.f.17.17"]' or 'e.f.17.15, e.f.17.17'.
export function segmentList(seg) {
  if (Array.isArray(seg)) return seg.map((x) => String(x).trim()).filter(Boolean);
  if (typeof seg !== 'string') return null;
  const t = seg.trim();
  if (t.startsWith('[')) {
    try { const a = JSON.parse(t); if (Array.isArray(a)) return a.map((x) => String(x).trim()).filter(Boolean); } catch { /* fall through */ }
  }
  if (!t.includes(',')) return null;
  return t.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim().replace(/^["'`]+|["'`]+$/g, '')).filter(Boolean);
}

// The path as the model knows it (project name or path inside its sandbox).
function shownPath(ctx, abs) {
  if (!abs) return '<project>';
  if (!ctx || !ctx.sandboxDir) return abs;
  const rel = path.relative(ctx.sandboxDir, abs);
  return rel && !rel.startsWith('..') ? rel : abs;
}

// The file and the file-local segment address behind a read.
function locate(jailedPath, coord) {
  if (!jailedPath || coord === undefined || coord === null) return null;
  let target = null;
  try { target = resolveProjectTarget(jailedPath); } catch { target = null; }
  if (target && target.kind === 'project') {
    let c = null;
    try { c = resolveCoordinate(target.project, String(coord)); } catch { c = null; }
    return c && c.kind === 'file' && c.segment ? { abs: c.absPath, local: String(c.segment) } : null;
  }
  try { if (fs.statSync(jailedPath).isFile()) return { abs: jailedPath, local: String(coord) }; } catch { /* not a file */ }
  return null;
}

// Short edit tokens: the model gets a 5-character id; the token body (project path, coordinate, file, content
// hash) stays here, per sandbox. A restart forgets them, and the error then asks for a fresh read.
const SHORT_TOKENS = new Map();
// Reads by (sandbox, project path, coordinate): an edit names the coordinate it read, and the recorded file hash
// tells whether the file changed since. Forgotten on restart: the answer then asks for a fresh read.
const READS = new Map();
const COORD_RE = /^[a-z]+(\.[a-z]+)*(\.\d+)*$/;
const SHORT_TOKENS_MAX = 20000;
const TOKEN_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';   // no l/o/0/1: easy to copy exactly
function shortId() {
  let id = '';
  for (let i = 0; i < 5; i++) id += TOKEN_CHARS[Math.floor(Math.random() * TOKEN_CHARS.length)];
  return id;
}

function makeToken(ctx, jailedPath, coord, abs) {
  const rel = (p) => path.relative(ctx.sandboxDir, p);
  const body = { p: rel(jailedPath), c: String(coord), f: rel(abs), h: fileHash(abs) };
  let id = shortId();
  while (SHORT_TOKENS.has(`${ctx.sandboxDir}|${id}`)) id = shortId();
  SHORT_TOKENS.set(`${ctx.sandboxDir}|${id}`, body);
  READS.set(`${ctx.sandboxDir}|${body.p}|${body.c}`, body);   // edit by coordinate: what was read, at which file state
  if (READS.size > SHORT_TOKENS_MAX) READS.delete(READS.keys().next().value);
  if (SHORT_TOKENS.size > SHORT_TOKENS_MAX) SHORT_TOKENS.delete(SHORT_TOKENS.keys().next().value);   // oldest first
  return id;
}

function readToken(ctx, token, args = {}) {
  try {
    const key = String(token).trim().replace(/^["'`]+|["'`]+$/g, '');
    if (COORD_RE.test(key) && !SHORT_TOKENS.has(`${ctx.sandboxDir}|${key}`)) {
      let b = null;
      if (typeof args.path === 'string' && args.path) {
        b = READS.get(`${ctx.sandboxDir}|${path.relative(ctx.sandboxDir, args.path)}|${key}`) || null;
      } else {   // no path: fine when exactly one project has a read of this coordinate
        const hits = [...READS.entries()].filter(([k]) => k.startsWith(`${ctx.sandboxDir}|`) && k.endsWith(`|${key}`));
        if (hits.length === 1) b = hits[0][1];
      }
      if (!b) return { notRead: true, coord: key };
      return { path: ctx.jailPath(b.p), coord: b.c, abs: ctx.jailPath(b.f), hash: b.h };
    }
    const b = SHORT_TOKENS.get(`${ctx.sandboxDir}|${key}`)
      || JSON.parse(Buffer.from(key, 'base64url').toString('utf8'));   // earlier long tokens still work
    if (!b || ['p', 'c', 'f', 'h'].some((k) => typeof b[k] !== 'string')) return null;
    return { path: ctx.jailPath(b.p), coord: b.c, abs: ctx.jailPath(b.f), hash: b.h };
  } catch { return null; }
}

// ── Indentation ──────────────────────────────────────────────────────────────
// The engine stores a segment as: first line without its indent, later lines at
// their full depth. Models get that wrong, so reads show the whole block from
// column 0 and edits take it the same way; the depth is added back here.
function lineIndent(abs, lines) {
  const start = Number(String(lines || '').split('-')[0]);
  if (!start) return '';
  const line = fs.readFileSync(abs, 'utf8').split('\n')[start - 1] || '';
  return line.match(/^[ \t]*/)[0];
}

function toShown(text, indent) {
  if (!indent || typeof text !== 'string') return text;
  return text.split('\n').map((l, i) => (i > 0 && l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');
}

function toEngine(content, indent, insert = false) {
  const all = String(content).replace(/\r\n/g, '\n').split('\n');
  // Leading empty lines ask for blank lines above the code: set them aside.
  let k = 0;
  while (k < all.length - 1 && all[k].trim() === '') k++;
  let lines = all.slice(k);
  // Sent at its depth in the file (first line indented too): make it relative.
  const first = lines[0].match(/^[ \t]*/)[0];
  if (first) lines = lines.map((l) => (l.startsWith(first) ? l.slice(first.length) : l.replace(/^[ \t]+/, '')));
  const body = indent ? lines.map((l, i) => (i === 0 || l.trim() === '' ? l : indent + l)).join('\n') : lines.join('\n');
  if (!k) return body;
  // Insert: plain newlines; the engine turns them into clean blank lines in
  // front of the spacing it copies (which brings the first line's indent).
  // Replace keeps the segment's own spacing in front, so after the blank lines
  // the first code line needs its indent here.
  return '\n'.repeat(k) + (insert ? body : indent + body);
}

// ── What can be done with a segment ──────────────────────────────────────────
const isContainer = (s) => !!(s && (s.container || Array.isArray(s.tree) || Array.isArray(s.children)));

function isSegmentRead(o) {
  return !!o && typeof o === 'object' && typeof o.id === 'string' && o.address !== undefined
    && typeof o.lines === 'string' && (o.text !== undefined || o.labelled_code !== undefined)
    && o.kind !== 'gap' && o.kind !== 'whitespace';
}

function optionsFor(seg, local) {
  const opts = [];
  // replace on a container swaps the WHOLE block (save layer: insert new + delete old, one save).
  opts.push('replace');
  opts.push('insert_before', 'insert_after', 'delete', seg.kind === 'deactivated' ? 'activate' : 'deactivate');
  const more = [];
  if (!String(local).includes('.')) more.push('move_after', 'move_before');   // the engine moves top-level segments only
  more.push('paste');
  return { opts, more };
}

function addEditBlock(o, ctx, jailedPath, coord) {
  const loc = locate(jailedPath, coord);
  if (!loc) return o;
  let indent = '';
  try { indent = lineIndent(loc.abs, o.lines); } catch { indent = ''; }
  let token;
  try { token = makeToken(ctx, jailedPath, coord, loc.abs); } catch { return o; }
  const { opts, more } = optionsFor(o, loc.local);
  const out = { ...o };
  // the engine's note describes its own replace (first line only); here replace on a block swaps all of it
  if (typeof out.note === 'string') out.note = out.note.replace(/ Replace on "[^"]*" itself changes only its first line\(s\)\./, ' replace on the block itself swaps the whole block.');
  if (typeof out.note === 'string') out.note = out.note.replace(/ Every part is now readable and editable by its address\./, ' Each part can also be opened on its own: edit="<its address>".');
  if (!isContainer(o) && typeof out.text === 'string') out.text = toShown(out.text, indent);
  // Extra actions, with what each one needs: only those this segment allows.
  const needs = more.map((m) => (m.startsWith('move_') ? `${m} (needs to="<address>")` : `${m} (needs from="<address>")`));
  out.edit = {
    options: opts,
    ...(needs.length ? { more: needs.join(', ') } : {}),
    open: 'This segment is open for one change. Send one of the options with edit, action (and content).',
    content_rule: 'Write content from column 0, like text above; it is indented for you. Start with an empty line for a blank line above it.',
    next: exEdit(coord, opts[0], shownPath(ctx, jailedPath)),
    ...(isContainer(o) ? { note: 'This block has parts. replace swaps the WHOLE block: send it complete, from its first line to its end. To change one part only, open that part: edit="<its address>".' } : {}),
  };
  return out;
}

// A plain read (segment=) is only reading: the code, and how to change it. Nothing is opened.
function readOnlyView(o, ctx, jailedPath, coord) {
  const loc = locate(jailedPath, coord);
  if (!loc) return o;
  let indent = '';
  try { indent = lineIndent(loc.abs, o.lines); } catch { indent = ''; }
  const out = { ...o };
  if (typeof out.note === 'string') {
    out.note = out.note.replace(/ Every part is now readable and editable by its address\./, ' Each part can be read, or opened for a change, by its address.')
      .replace(/ Replace on "[^"]*" itself changes only its first line\(s\)\./, '');
  }
  if (!isContainer(o) && typeof out.text === 'string') out.text = toShown(out.text, indent);
  out.next = `To replace it, insert code before/after it, move or delete it, open it: ${exOpen(shownPath(ctx, jailedPath), coord)}`;
  return out;
}

function augmentRead(res, args, ctx) {
  const obj = parse(res);
  if (!obj) return res;
  const list = segmentList(args.segment);
  if (list && Array.isArray(obj.segments)) {
    const addrs = list.slice(0, 20);
    if (addrs.length !== obj.segments.length) return res;
    obj.segments = obj.segments.map((s, i) => (isSegmentRead(s) ? readOnlyView(s, ctx, args.path, addrs[i]) : s));
    return wrap(obj);
  }
  return isSegmentRead(obj) ? wrap(readOnlyView(obj, ctx, args.path, args.segment)) : res;
}

// ── Errors that teach the right call ─────────────────────────────────────────
function oldParamError(args, ctx) {
  const key = OLD_EDIT_KEYS.find((k) => args[k] !== undefined && args[k] !== null && args[k] !== false);
  if (!key) return null;
  let target = args[key];
  if (key === 'insert') target = args.insert && Array.isArray(args.insert.between) ? args.insert.between[0] : null;
  else if (key === 'delete') target = Array.isArray(args.delete) ? args.delete[0] : args.delete;
  else if (key === 'move') target = args.move ? args.move.seg : null;
  else if (key === 'paste') target = args.paste ? args.paste.to : null;
  const action = OLD_TO_ACTION[key];
  return {
    error: `"${key}=" is no longer used, so nothing was changed. Changing code takes two calls: open the segment with edit="<coordinate>", then send the action.`,
    example: [
      `1) ${exRead(shownPath(ctx, args.path), typeof target === 'string' ? target : '<coordinate>')}`,
      `2) ${exEdit('<coordinate from step 1>', action, '<project>')}`,
    ],
  };
}

function strayEditFields(args, ctx) {
  if (args.edit !== undefined) return null;
  const stray = ['content', 'to', 'from'].filter((k) => args[k] !== undefined);
  const action = args.action !== undefined && args.action !== 'status' ? args.action : null;
  if (!stray.length && !action) return null;
  const act = action && EDIT_ACTIONS.includes(action) ? action : 'replace';
  return {
    error: `${[...stray, ...(action ? ['action'] : [])].join(', ')} given without edit, so nothing was changed. Changing code goes through edit: open the segment, then send the action.`,
    example: [
      `1) ${exOpen(shownPath(ctx, args.path), args.segment !== undefined && !Array.isArray(args.segment) ? args.segment : '<coordinate>')}`,
      `2) ${exEdit('<that coordinate>', act, shownPath(ctx, args.path))}`,
    ],
  };
}

// ── Step 2: the edit ─────────────────────────────────────────────────────────
// Neighbouring gap address (siblings step by 2, gaps sit in between); the
// engine steps off a gap anchor to the nearest real segment.
function neighbour(coord, d) {
  const parts = String(coord).split('.');
  const n = Number(parts.pop());
  if (!Number.isInteger(n) || n + d < 1) return null;
  return [...parts, String(n + d)].join('.');
}

// Small models mangle the call shape: {"action**: ": {"name": "replace", "content": ...}}, Action, a nested
// object. Understand those instead of rejecting them.
function normalizeEditArgs(args) {
  const a = { ...args };
  const takeKey = (want) => {
    if (a[want] !== undefined) return;
    const k = Object.keys(a).find((x) => x !== want && x.toLowerCase().replace(/[^a-z_]/g, '').includes(want));
    if (k) { a[want] = a[k]; delete a[k]; }
  };
  takeKey('action');
  if (a.action && typeof a.action === 'object' && !Array.isArray(a.action)) {
    const o = a.action;
    a.action = o.name ?? o.action ?? o.type ?? o.verb;
    for (const k of ['content', 'to', 'from']) if (a[k] === undefined && o[k] !== undefined) a[k] = o[k];
  }
  takeKey('content');
  if (typeof a.action === 'string') a.action = a.action.trim().toLowerCase().replace(/[^a-z_]/g, '');
  return a;
}

// Content copied from a read display: drop the [coordinate] labels of the edited file (only when the first
// non-empty line starts with one, and only labels of that file), then the common indentation.
function cleanContent(content, coord) {
  if (typeof content !== 'string') return { content, cleaned: [] };
  const cleaned = [];
  let lines = content.replace(/\r\n/g, '\n').split('\n');
  const fileCoord = String(coord).split(/\.(?=\d)/)[0];
  const esc = fileCoord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const label = /^\d/.test(fileCoord) ? /^\[\d+(\.\d+)*\] ?/ : new RegExp(`^\\[${esc}(\\.\\d+)*\\] ?`);
  const first = lines.find((l) => l.trim() !== '');
  if (first !== undefined && label.test(first)) {
    lines = lines.map((l) => l.replace(label, ''));
    cleaned.push('removed the [address] labels copied from the read (they are display only)');
  }
  const ind = lines.filter((l) => l.trim() !== '').map((l) => l.match(/^[ \t]*/)[0].length);
  const common = ind.length ? Math.min(...ind) : 0;
  if (common > 0) {
    lines = lines.map((l) => l.slice(Math.min(common, l.match(/^[ \t]*/)[0].length)));
    cleaned.push(`removed ${common} columns of common indentation (write from column 0; it is indented for you)`);
  }
  return { content: lines.join('\n'), cleaned };
}

// After a save every open segment of that file is closed: coordinates may have moved.
function closeFile(ctx, abs) {
  const rel = path.relative(ctx.sandboxDir, abs);
  for (const [k, b] of READS) if (k.startsWith(`${ctx.sandboxDir}|`) && b.f === rel) READS.delete(k);
}

async function runEdit(inner, args, ctx) {
  args = normalizeEditArgs(args);
  const action = typeof args.action === 'string' ? args.action : '';
  const proj = typeof args.path === 'string' && args.path ? shownPath(ctx, args.path) : '<project>';
  const tokenEx = (act) => exEdit(args.edit, act || 'replace', proj);
  if (args.segment !== undefined || args.search !== undefined) {
    return { error: 'An edit call takes only path, edit, action and content (to/from for move/paste). Reading (segment) and changing (edit) are separate calls, so nothing was changed.', example: exOpen(proj, String(args.edit)) };
  }
  // edit alone opens the segment: its current code and the actions
  if (!action && args.content === undefined && args.to === undefined && args.from === undefined) {
    const coord = String(args.edit).trim();
    if (typeof args.path !== 'string' || !args.path) {
      return { error: 'Opening a segment needs path (the project) and edit (the coordinate).', example: exOpen('<project>', coord) };
    }
    const seg = parse(await inner.handler({ path: args.path, segment: coord }, ctx));
    if (!isSegmentRead(seg)) {
      return { error: seg && seg.error ? seg.error : `Nothing to open at ${coord}.`, example: exOpen(proj, '<coordinate>') };
    }
    return addEditBlock(seg, ctx, args.path, coord);   // registers it as open
  }
  const t = readToken(ctx, args.edit, args);
  if (t && t.notRead) {
    return {
      error: `${t.coord} is not open, so nothing was changed. Open it first: you get its current code and the actions.`,
      example: exOpen(proj, t.coord),
    };
  }
  if (!t) {
    return {
      error: 'edit takes a coordinate (e.g. "e.h.31.21.1"), so nothing was changed.',
      example: exOpen(proj, '<coordinate>'),
    };
  }
  const p = shownPath(ctx, t.path);
  const { content: cleanedContent, cleaned } = cleanContent(args.content, t.coord);
  if (typeof args.content === 'string') args = { ...args, content: cleanedContent };
  if (!EDIT_ACTIONS.includes(action)) {
    return { error: `action must be one of the options from your read (${EDIT_ACTIONS.join(', ')}). Nothing was changed.`, example: tokenEx('replace') };
  }
  if (NEEDS_CONTENT.has(action) && typeof args.content !== 'string') {
    return { error: `${action} needs content: the new code, from column 0. Nothing was changed.`, example: tokenEx(action) };
  }
  if (!NEEDS_CONTENT.has(action) && args.content !== undefined) {
    return { error: `${action} takes no content. Nothing was changed. To change the code itself use action="replace".`, example: tokenEx(action) };
  }
  if (action.startsWith('move_') && typeof args.to !== 'string') {
    return { error: `${action} needs to="<address>": where to move the segment. Nothing was changed.`, example: tokenEx(action) };
  }
  if (action === 'paste' && typeof args.from !== 'string') {
    return { error: 'paste needs from="<address>": the segment to copy. Nothing was changed.', example: tokenEx(action) };
  }

  // Spent or out of date: hand back that address read again, with a new token.
  let current = null;
  try { current = fileHash(t.abs); } catch { current = null; }
  const loc = locate(t.path, t.coord);
  if (current === null) {
    return { error: 'This file no longer exists. Nothing was changed.', example: exRead(p, '<coordinate>') };
  }
  if (current !== t.hash || !loc || loc.abs !== t.abs) {
    let fresh = parse(await inner.handler({ path: t.path, segment: t.coord }, ctx));
    if (isSegmentRead(fresh)) fresh = addEditBlock(fresh, ctx, t.path, t.coord);
    return {
      stale: true,
      nothing_saved: true,
      reason: 'The file changed since you opened this segment (every save changes the file). It is opened again below with its current code: check it is still the code you meant, then send the action.',
      current: fresh,
    };
  }

  // Read it now: this unlocks it in the engine, in this same request.
  const seg = parse(await inner.handler({ path: t.path, segment: t.coord }, ctx));
  if (!isSegmentRead(seg)) {
    return { error: 'This segment could not be read again. Nothing was changed.', example: exRead(p, t.coord), detail: seg && seg.error ? seg.error : undefined };
  }
  const { opts, more } = optionsFor(seg, loc.local);
  if (![...opts, ...more].includes(action)) {
    return {
      error: `"${action}" is not possible on this segment. Possible: ${opts.join(', ')}; also ${more.join(', ')}. Nothing was changed.`,
      ...(isContainer(seg) && action === 'replace' ? { why: 'This is a container: replace would change only its first line. Read the child you want to change and edit that one.' } : {}),
      example: tokenEx(opts[0]),
    };
  }
  let indent = '';
  try { indent = lineIndent(t.abs, seg.lines); } catch { indent = ''; }
  const content = typeof args.content === 'string' ? toEngine(args.content, indent, action.startsWith('insert_')) : undefined;

  const call = { path: t.path };
  if (action === 'replace' && isContainer(seg)) {
    // whole block: the save layer inserts the new block after the old one and deletes the old one, one save
    call.replace_block = t.coord; call.replace_block_next = neighbour(t.coord, 1) || 'end'; call.content = content;
  } else if (action === 'replace') { call.replace = t.coord; call.content = content; }
  else if (action === 'delete') call.delete = [t.coord];
  else if (action === 'deactivate') call.deactivate = t.coord;
  else if (action === 'activate') call.activate = t.coord;
  else if (action === 'move_after') call.move = { seg: t.coord, after: args.to };
  else if (action === 'move_before') call.move = { seg: t.coord, before: args.to };
  else if (action === 'paste') {
    await inner.handler({ path: t.path, segment: args.from }, ctx);   // the source must be shown too
    await inner.handler({ path: t.path, segment: t.coord }, ctx);
    call.paste = { from: args.from, to: t.coord };
  } else if (action === 'insert_before') call.insert = { between: [neighbour(t.coord, -1) || 'start', t.coord], content };
  else if (action === 'insert_after') call.insert = { between: [t.coord, neighbour(t.coord, 1) || 'end'], content };

  let res = await inner.handler(call, ctx);
  let out = parse(res);
  // No gap on that side (first or last child): anchor on start / end instead.
  if (call.insert && out && typeof out.error === 'string' && /No segment at address/.test(out.error)) {
    call.insert.between = action === 'insert_before' ? ['start', t.coord] : [t.coord, 'end'];
    res = await inner.handler(call, ctx);
    out = parse(res);
  }
  if (!out) return parse(res) || { error: 'The edit returned no answer.' };
  if (out.rejected) {
    out.next = `Nothing was saved and the file is unchanged; the segment is still open. Fix the content and send it again: ${tokenEx(action)}`;
  } else if (out.saved) {
    closeFile(ctx, t.abs);
    out.next = `Saved. The open segments of this file are closed (coordinates may have moved). To change more: ${exOpen(p, '<coordinate from now>')}`;
  } else if (out.error) {
    out.example = exOpen(p, t.coord);
  }
  if (cleaned.length && out && typeof out === 'object') out.cleaned = cleaned;   // so the model learns the format
  return out;
}

// ── Stop repeat failures ─────────────────────────────────────────────────────
const failures = new Map();   // sandbox -> { sig, count }

function guard(ctx, args, res) {
  const key = (ctx && ctx.sandboxDir) || '_';
  const obj = parse(res);
  const failed = !!obj && !!(obj.error || obj.rejected || obj.stale);
  if (!failed) { failures.delete(key); return res; }
  const sig = createHash('sha1').update(JSON.stringify(args)).digest('hex');
  const prev = failures.get(key);
  const count = prev && prev.sig === sig ? prev.count + 1 : 1;
  failures.set(key, { sig, count });
  if (count < REPEAT_LIMIT) return res;
  obj.stop = `This exact call has failed ${count} times in a row. Do not send it again: stop and tell the user what is going wrong.`;
  return wrap(obj);
}

// ── The tool the server sees ─────────────────────────────────────────────────
export const DESCRIPTION = 'Read code and change it safely. read_file() lists your projects. ' +
  'READING: read_file(path="<project>") shows its file nodes: coordinate, file name and data flow (→ uses, ← used by, ext: databases/servers). ' +
  'segment="<file coordinate>" (e.g. "e.h") shows a file: its functions and classes with coordinates; segment="<coordinate>" (e.g. "e.h.31") shows that code. ' +
  'Several at once with a list: segment=["e.h.31.3", "e.h.31.13"]. ' +
  'search="<word>" finds it in the whole project without opening anything: file nodes with the coordinates of definitions and of the code containing it. ' +
  'A big block lists its parts: read the part you need. "[off] ..." is deactivated code. ' +
  'CHANGING CODE TAKES TWO CALLS: 1) read_file(path="<project>", edit="<coordinate>") opens it: you get its current code and the actions. ' +
  '2) read_file(path="<project>", edit="<coordinate>", action="<one action>", content="<new code>") applies the change. ' +
  'Write content from column 0; it is indented for you. replace on a block (a function, loop, class ...) swaps the whole block. ' +
  'Every change is validated and saved at once. If validation fails (level 1: syntax, level 2: checks such as a linter), ' +
  'nothing is saved and the errors are shown: fix the content and send it again. ' +
  'A save closes the open segments of that file: open again for the next change. ' +
  'You cannot break a file: every change is validated before it is saved, a failing change saves nothing, and undo reverts saved changes. ' +
  'So do not plan around mistakes: open the segment, send the change, read the answer. ' +
  'Every action uses coordinates. ' +
  'path is always a project name. undo=true reverts the last saved change, undo=<1-10> that many. trace=true: what a file connects to, or a project data-flow map.';

// What the model sees carries no line numbers outside search results: it works by coordinates only.
// (Line ranges stay available inside the tool, e.g. for indentation; only the final answer drops them.)
function stripLines(res) {
  const obj = parse(res);
  if (!obj || typeof obj !== 'object') return res;   // search results too: no line numbers anywhere
  const scrub = (v) => {
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === 'lines' || k === 'line' || k === 'line_count' || k === 'start_line' || k === 'end_line') continue;
        if (k === 'id' && typeof x === 'string' && /^seg_/.test(x)) continue;   // internal segment key, not a handle
        o[k] = scrub(x);
      }
      return o;
    }
    if (typeof v === 'string') return v.replace(/\s+\(lines? \d+(?:-\d+)?\)/g, '').replace(/\s+\(\d+-\d+\)/g, '');
    return v;
  };
  const out = scrub(obj);
  for (const k of ['segments', 'structure']) {   // file map lines like "31  function contacts  (19-57)  [12 parts]"
    if (Array.isArray(out[k])) out[k] = out[k].map((x) => (typeof x === 'string' ? x.replace(/\s+\(\d+-\d+\)/, '') : x));
  }
  return wrap(out);
}

export function withEditFlow(inner) {
  const schema = { ...inner.schema };
  // The old address-based edit parameters are gone from the list entirely.
  // The schema object below is passthrough, so a model that still sends them
  // reaches oldParamError (a clear error with the right call) instead of the
  // SDK silently dropping them and turning the call into a plain read.
  for (const k of OLD_EDIT_KEYS) delete schema[k];
  schema.action = z.enum(['status', ...EDIT_ACTIONS]).optional()
    .describe('With edit: one of the actions listed when you opened the segment. Without edit: "status" lists open buffers.');
  schema.edit = z.string().optional()
    .describe('The coordinate of the code to change (e.g. "e.h.31.21.1"). Alone (with path): opens it, showing its current code and the actions. With action (and content): applies the change.');
  schema.content = z.string().optional()
    .describe('New code for replace, insert_before or insert_after, written from column 0 (it is indented for you).');
  schema.to = z.string().optional().describe('move_after / move_before: the address to move the segment next to.');
  schema.from = z.string().optional().describe('paste: the address of the segment to copy.');

  return {
    ...inner,
    description: DESCRIPTION,
    schema,
    inputSchema: z.object(schema).passthrough(),   // registered as given (server-sandbox.js loadTools)
    async handler(args, ctx) {
      const a = args || {};
      let res;
      const bad = oldParamError(a, ctx) || strayEditFields(a, ctx);
      if (bad) res = wrap(bad);
      else if (a.edit !== undefined) res = wrap(await runEdit(inner, a, ctx));
      else {
        res = await inner.handler(a, ctx);
        if (a.segment !== undefined && a.path !== undefined && a.search === undefined) res = augmentRead(res, a, ctx);
      }
      return guard(ctx, a, stripLines(res));
    },
  };
}
