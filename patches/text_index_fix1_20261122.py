#!/usr/bin/env python3
# text index fixes after the offline test:
#  1. the files table records .txt files as language 'text' (read_file's detectLanguage says 'plaintext'):
#     search took only 'plaintext'/'markdown' and skipped every .txt file. Map 'text' -> 'plaintext'.
#  2. meaning hits in a document that is all about one topic never pass the z test (everything is similar):
#     an optional absolute score also qualifies a segment (ITAMOS_TEXT_MEANING_ABS, plus floor
#     ITAMOS_TEXT_MEANING_MIN). pickMeaningMatches takes them as options; web_skeleton passes none -> unchanged.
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
    shutil.copy2(p, p + '.bak-textindex-fix1-20261122')
    open(p, 'w').write(src)
    print('patched', rel)

patch('tools/master-architect/lib/text_index.js', [
    ("export const TEXT_LANGS = new Set(['plaintext', 'markdown']);\n",
     "export const TEXT_LANGS = new Set(['plaintext', 'markdown']);\n"
     "// The segmenter language of a file from the files table ('text' there = plain text), or null if not text.\n"
     "export function textLangOf(fileLanguage) {\n"
     "  if (fileLanguage === 'text') return 'plaintext';\n"
     "  return TEXT_LANGS.has(fileLanguage) ? fileLanguage : null;\n"
     "}\n"),
    ("export const MEANING_MAX = 10;\n",
     "export const MEANING_MAX = 10;\n"
     "// Text search (read_file) only: a segment at or above ABS also qualifies when it does not stand out from its\n"
     "// corpus (a document all about one topic), and nothing below MIN counts. Qwen3-Embedding: ~0.55 / ~0.45.\n"
     "const TEXT_MEANING_ABS = parseFloat(process.env.ITAMOS_TEXT_MEANING_ABS || 'Infinity');\n"
     "const TEXT_MEANING_MIN = parseFloat(process.env.ITAMOS_TEXT_MEANING_MIN || String(MEANING_MIN));\n"),
    ('''export function pickMeaningMatches(scored, max = MEANING_MAX) {
  if (!scored.length) return [];''',
     '''// opts: { min, abs } override the floor and add the absolute-score qualifier (read_file's text search).
export function pickMeaningMatches(scored, max = MEANING_MAX, opts = {}) {
  if (!scored.length) return [];
  const floor = opts.min ?? MEANING_MIN, abs = opts.abs ?? Infinity;'''),
    ('''  if (top < MEANING_MIN) return [];
  const small = sorted.length < MEANING_SMALL;
  const topZ = (top - mean) / sd;
  return sorted
    .map((m) => ({ ...m, z: (m.score - mean) / sd }))
    .filter((m) => m.score >= MEANING_MIN
      && (small || m.z >= MEANING_Z)''',
     '''  if (top < floor) return [];
  const small = sorted.length < MEANING_SMALL;
  const topZ = (top - mean) / sd;
  return sorted
    .map((m) => ({ ...m, z: (m.score - mean) / sd }))
    .filter((m) => m.score >= floor
      && (small || m.z >= MEANING_Z || m.score >= abs)'''),
    ('  return pickMeaningMatches(scored);\n}',
     '  return pickMeaningMatches(scored, MEANING_MAX, { min: TEXT_MEANING_MIN, abs: TEXT_MEANING_ABS });\n}'),
])

patch('sandbox_tools/read_file.js', [
    ("import { TEXT_LANGS, textIndexOn, textIndexFresh, indexTextSegments, textMeaningSearch } from '../tools/master-architect/lib/text_index.js';",
     "import { textLangOf, textIndexOn, textIndexFresh, indexTextSegments, textMeaningSearch } from '../tools/master-architect/lib/text_index.js';"),
    ("    const textFiles = files.filter((f) => TEXT_LANGS.has(f.language));",
     "    const textFiles = files.filter((f) => textLangOf(f.language));"),
    ('''        await segmentFile(f.abs_path, content, f.language,
          (segs, text) => indexTextSegments(segs, text, { filePath: f.abs_path, lang: f.language, shorten }));''',
     '''        const lang = textLangOf(f.language);
        await segmentFile(f.abs_path, content, lang,
          (segs, text) => indexTextSegments(segs, text, { filePath: f.abs_path, lang, shorten }));'''),
])
print('done')
