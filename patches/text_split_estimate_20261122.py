#!/usr/bin/env python3
# Long-chunk split: replace the "UTF-8 bytes / 3" token estimate (measured with the Qwen3 tokenizer: English 4.7,
# code 2.9, Greek 2.2 bytes per token -> Greek parts of 2429 and code parts of 1840 tokens, over the 1800 limit)
# by a per-character-class estimate:
#   ASCII word        ceil(length / 5) tokens
#   ASCII symbol      1 token each (punctuation, brackets, operators: what code is made of)
#   non-ASCII letter  1.1 tokens each (Greek, Cyrillic, CJK ... Qwen3 splits Greek almost per letter)
# and a target of 1700 estimated tokens (ITAMOS_EMBED_PIECE_TOKENS - 100) for margin under the limit.
import shutil, sys
P = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib/segmenter.js'
src = open(P).read()
pairs = [
    ('''// title) and one readable, editable segment. Tokens estimated as UTF-8 bytes / 3 (no tokenizer here; this
// overestimates for English and Greek, so parts stay under the limit).
const SPLIT_TOKENS = parseInt(process.env.ITAMOS_EMBED_PIECE_TOKENS || '1800', 10);
const SPLIT_BYTES = SPLIT_TOKENS * 3;
const _bytes = (s) => Buffer.byteLength(s, 'utf8');''',
     '''// title) and one readable, editable segment. No tokenizer here: tokens are estimated per character class
// (measured with the Qwen3 tokenizer): ASCII words ~1 token per 5 letters, ASCII symbols 1 each (code), non-ASCII
// letters 1.1 each (Greek is split almost per letter). Target 100 tokens under the embedder's piece limit.
const SPLIT_TOKENS = parseInt(process.env.ITAMOS_EMBED_PIECE_TOKENS || '1800', 10) - 100;
function _estTokens(s) {
  let t = 0;
  for (const m of s.matchAll(/[A-Za-z0-9_]+|[!-/:-@[-`{-~]|[^\\x00-\\x7F\\s]/g)) {
    const w = m[0];
    if (w.charCodeAt(0) > 0x7f) t += 1.1;
    else if (w.length === 1 && !/[A-Za-z0-9_]/.test(w)) t += 1;
    else t += Math.ceil(w.length / 5);
  }
  return t;
}'''),
    ('''function _windowEnd(text, start) {
  // largest end with bytes(text[start, end)) <= SPLIT_BYTES (bytes >= chars, so start + SPLIT_BYTES chars bounds it)
  let lo = start, hi = Math.min(text.length, start + SPLIT_BYTES);
  if (_bytes(text.slice(start, hi)) <= SPLIT_BYTES) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (_bytes(text.slice(start, mid)) <= SPLIT_BYTES) lo = mid; else hi = mid - 1;
  }
  return Math.max(lo, start + 1);
}''',
     '''function _windowEnd(text, start) {
  // largest end with estTokens(text[start, end)) <= SPLIT_TOKENS (every token covers <= 8 characters here,
  // so start + 8 * SPLIT_TOKENS bounds the search)
  let lo = start, hi = Math.min(text.length, start + 8 * SPLIT_TOKENS);
  if (_estTokens(text.slice(start, hi)) <= SPLIT_TOKENS) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (_estTokens(text.slice(start, mid)) <= SPLIT_TOKENS) lo = mid; else hi = mid - 1;
  }
  return Math.max(lo, start + 1);
}'''),
    ('''  if (_bytes(text) <= SPLIT_BYTES) return [seg];''',
     '''  if (_estTokens(text) <= SPLIT_TOKENS) return [seg];'''),
    ('''  while (_bytes(text.slice(start)) > SPLIT_BYTES) {''',
     '''  while (_estTokens(text.slice(start)) > SPLIT_TOKENS) {'''),
]
for old, new in pairs:
    n = src.count(old)
    if n != 1:
        sys.exit(f'pattern found {n} times, expected 1:\n{old[:160]}')
    src = src.replace(old, new)
shutil.copy2(P, P + '.bak-textsplit-est-20261122')
open(P, 'w').write(src)
print('patched segmenter.js')
