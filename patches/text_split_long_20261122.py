#!/usr/bin/env python3
# Text segmenter: split chunks that are too long for one embedding (a solid block with no blank line or heading).
#  - plain text and markdown only (json/yaml/toml/ini/env and config files keep their segmentation)
#  - budget = the embedder's piece limit (ITAMOS_EMBED_PIECE_TOKENS, default 1800 tokens); the segmenter has no
#    tokenizer, so tokens are estimated as UTF-8 bytes / 3, which overestimates for English and Greek alike -
#    parts land under the limit (the embedder's own tokenizer still cuts anything that would not)
#  - cut at the last sentence end in the window (. ! ? … ; 。 then whitespace, not followed by a lowercase letter:
#    "e.g. the" and "3.14" do not end a sentence); code blocks at the last line end; then line end, space, hard cut
#  - parts are adjacent ranges of the original chunk: joining all segments still gives the exact file
# Also lib/text_index.js: only segments without any word ("---") go without a vector (was: under 3 words), so
# every segment with text can be found by search.
import shutil, sys
R = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib/'

def patch(rel, pairs):
    p = R + rel
    src = open(p).read()
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            sys.exit(f'{rel}: pattern found {n} times, expected 1:\n{old[:200]}')
        src = src.replace(old, new)
    shutil.copy2(p, p + '.bak-textsplit-20261122')
    open(p, 'w').write(src)
    print('patched', rel)

SPLIT_FN = r'''
// ── Long text chunks ────────────────────────────────────────────────────────────────────────────────────────
// A plain-text / markdown chunk over the embedder's piece limit (a solid block: no blank line or heading to split
// on) becomes several adjacent segments, cut at sentence ends, so every part is one embedding (one vector, one
// title) and one readable, editable segment. Tokens estimated as UTF-8 bytes / 3 (no tokenizer here; this
// overestimates for English and Greek, so parts stay under the limit).
const SPLIT_TOKENS = parseInt(process.env.ITAMOS_EMBED_PIECE_TOKENS || '1800', 10);
const SPLIT_BYTES = SPLIT_TOKENS * 3;
const _bytes = (s) => Buffer.byteLength(s, 'utf8');
// Sentence end: punctuation (closing quotes/brackets allowed), whitespace, and the next sentence does not start
// with a lowercase letter. Cut position = after the whitespace.
const SENTENCE_END = /[.!?…;。]["'”’»)\]]*\s+(?!\p{Ll})/gu;

function _windowEnd(text, start) {
  // largest end with bytes(text[start, end)) <= SPLIT_BYTES (bytes >= chars, so start + SPLIT_BYTES chars bounds it)
  let lo = start, hi = Math.min(text.length, start + SPLIT_BYTES);
  if (_bytes(text.slice(start, hi)) <= SPLIT_BYTES) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (_bytes(text.slice(start, mid)) <= SPLIT_BYTES) lo = mid; else hi = mid - 1;
  }
  return Math.max(lo, start + 1);
}

function _cutIn(win, isCode) {
  const minCut = Math.floor(win.length * 0.3);   // never a tiny first part
  if (!isCode) {
    let cut = -1;
    for (const m of win.matchAll(SENTENCE_END)) if (m.index + m[0].length >= minCut) cut = m.index + m[0].length;
    if (cut > 0 && cut < win.length) return cut;
  }
  const nl = win.lastIndexOf('\n');
  if (nl >= minCut) return nl + 1;
  if (!isCode) {
    const sp = win.lastIndexOf(' ');
    if (sp >= minCut) return sp + 1;
  }
  return win.length;   // hard cut
}

function splitLongSegment(seg, content) {
  const text = content.slice(seg.startByte, seg.endByte);
  if (_bytes(text) <= SPLIT_BYTES) return [seg];
  const isCode = seg.kind === 'code_block';
  const ranges = [];
  let start = 0;
  while (_bytes(text.slice(start)) > SPLIT_BYTES) {
    const end = _windowEnd(text, start);
    const cut = _cutIn(text.slice(start, end), isCode);
    ranges.push([start, start + cut]);
    start += cut;
  }
  if (start < text.length) ranges.push([start, text.length]);
  return ranges.map(([a, b], k) => {
    const from = seg.startByte + a, to = seg.startByte + b;
    if (k === 0) return { ...seg, endByte: to, endLine: byteToLine(content, to - 1) };
    const part = content.slice(from, to);
    const first = (part.split('\n').find((l) => l.trim().length > 0) || '').trim();
    const name = first.length > 60 ? first.slice(0, 57) + '...' : (first || '(blank)');
    const kind = seg.kind === 'heading' ? 'paragraph' : seg.kind;   // only the first part carries the heading line
    const out = { id: freshId(), kind, name, startByte: from, endByte: to,
                  startLine: byteToLine(content, from), endLine: byteToLine(content, to - 1) };
    if (kind !== 'code_block') out._needsAiTitle = true;
    return out;
  });
}
'''

patch('segmenter.js', [
    ('async function segmentPlainText(content, language, aiTitle) {',
     SPLIT_FN.lstrip('\n') + '\nasync function segmentPlainText(content, language, aiTitle) {'),
    ('''  flushChunk();

  // Cover every byte, same rule as walkSegments''',
     '''  flushChunk();

  // Plain text / markdown: chunks over the embedder's limit are cut into parts at sentence ends (see above).
  if (language === 'plaintext' || language === 'markdown') {
    const split = segments.flatMap((seg) => splitLongSegment(seg, content));
    segments.length = 0;
    segments.push(...split);
  }

  // Cover every byte, same rule as walkSegments'''),
])

patch('text_index.js', [
    ("const MIN_WORDS = 3;               // shorter segments (\"---\", a lone word) are not embedded\n",
     "const MIN_WORDS = 1;               // a segment without any word (\"---\", \"***\") is not embedded; every other is\n"),
])
print('done')
