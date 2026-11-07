// Pointers from the embedder: an untitled segment is named by its most central
// sentence (the one whose vector is closest to the whole segment's), cut to about
// 10 words. One /v1/embeddings call per segment (segment + its sentences in one
// batch); nothing is generated, so nothing is invented.
// On with ITAMOS_POINTERS=embed; uses ITAMOS_EMBEDDER_URL / ITAMOS_EMBEDDER_MODEL.

export const POINTERS_EMBED = process.env.ITAMOS_POINTERS === 'embed';
const EMBEDDER_URL = (process.env.ITAMOS_EMBEDDER_URL ?? 'http://127.0.0.1:8091').replace(/\/$/, '');
const EMBEDDER_MODEL = process.env.ITAMOS_EMBEDDER_MODEL || 'embeddinggemma';
const POINTER_WORDS = 10;
const MAX_SENTENCES = 40;
const MAX_CHARS = 8000;   // ~2k tokens: a bigger segment has no central sentence worth naming it by (keeps its own name)

const words = (s) => (String(s || '').match(/[\p{L}\p{N}_]+/gu) || []).length;

export function sentences(text) {
  const out = [];
  // Not part of a sentence: images (alt text is often code or a badge), bare URLs,
  // bold/italic marks; a markdown link keeps only its text.
  const clean = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, ' ')
    .replace(/(\*\*|__)(.+?)\1/g, '$2');
  // Only a blank line ends a block: text is often wrapped inside a sentence.
  for (const block of clean.split(/\n\s*\n/)) {
    // A new sentence starts with a capital letter or digit in any script (Greek too).
    for (const s of block.replace(/\s+/g, ' ').split(/(?<=[.!?;])\s+(?=["'(\[«]?[\p{Lu}\p{N}])/u)) {
      const t = s.trim();
      // A sentence, not a lone link or label: at least 4 words.
      if (t.length >= 15 && t.length <= 600 && words(t) >= 4) out.push(t);
    }
  }
  if (out.length <= MAX_SENTENCES) return out;
  const step = out.length / MAX_SENTENCES;   // spread over the whole segment, not just its start
  return Array.from({ length: MAX_SENTENCES }, (_, k) => out[Math.floor(k * step)]);
}

export function shortPointer(s) {
  const words = s.split(' ');
  const cut = words.slice(0, POINTER_WORDS).join(' ').replace(/[\s,;:.\-–—]+$/, '');
  return words.length > POINTER_WORDS ? cut + ' …' : cut;
}

// A paragraph that is only images (a picture, a badge, a gallery row) gets a short name
// saying so: `image "alt"` when the alt text is a short phrase, otherwise the file name
// (alt text is often code or empty). The full links stay in the segment's text and show
// when the element is opened, so a page of many images doesn't fill the map with URLs.
// Returns null when the paragraph has real text besides its images.
const IMG_RE = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
export function imageName(text) {
  const imgs = [...text.matchAll(IMG_RE)];
  if (!imgs.length) return null;
  // What is left without the images and the links wrapped around them.
  const rest = text.replace(IMG_RE, ' ').replace(/\[\s*\]\([^)]*\)/g, ' ').replace(/[\s[\]()]+/g, ' ').trim();
  if (words(rest) >= 4) return null;
  const label = ([, alt, src]) => {
    const a = (alt || '').replace(/https?:\/\/\S+/g, '').trim();
    if (a && words(a) >= 1 && words(a) <= 8 && !/[|`$<>{}=]/.test(a)) return `"${a}"`;
    const file = decodeURIComponent((src.split(/[?#]/)[0].split('/').pop() || src));
    return file.length > 40 ? file.slice(0, 37) + '…' : file;
  };
  if (imgs.length === 1) return `image ${label(imgs[0])}`;
  const shown = imgs.slice(0, 3).map(label).join(', ');
  return `${imgs.length} images: ${shown}${imgs.length > 3 ? ', …' : ''}`;
}


// The pointer for a text, or null (embedder off, too big, no usable sentence, or failure).
export async function embedPointer(text) {
  if (!EMBEDDER_URL || text.length > MAX_CHARS) return null;
  const sents = sentences(text.replace(/\[edit\]/gi, ' ').replace(/\[\d+\]/g, ''));
  if (!sents.length) return null;
  if (sents.length === 1) return shortPointer(sents[0]);
  try {
    const res = await fetch(EMBEDDER_URL + '/v1/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBEDDER_MODEL, input: [text, ...sents] }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return null;
    const vecs = (await res.json()).data.map((r) => r.embedding);
    const norm = (v) => Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
    const whole = vecs[0], wn = norm(whole);
    let best = 0, bestScore = -2;
    for (let k = 1; k < vecs.length; k++) {
      const v = vecs[k];
      let dot = 0; for (let i = 0; i < v.length; i++) dot += v[i] * whole[i];
      const score = dot / (wn * norm(v));
      if (score > bestScore) { bestScore = score; best = k - 1; }
    }
    return shortPointer(sents[best]);
  } catch {
    return null;
  }
}
