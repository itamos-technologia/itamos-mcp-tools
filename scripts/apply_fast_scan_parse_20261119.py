#!/usr/bin/env python3
"""Fast scan parse (2026-11-19): the scan maps C/C++ files with ONE plain tree-sitter parse
instead of the macro-masking search (parseCFamilyAsync). Measured on llama.cpp (1,680 C/C++
files): segments identical to the masking search in 1,632 files (97%), 31.6 s vs 309 s.
read_file still segments with the full masking when a file is opened (loadFresh ->
segmentFile -> parseCFamilyAsync), so reading and editing keep today's accuracy.
1) lib/segmenter.js: add parseTreeFast (same grammar choice as parseTreeAsync, incl. the
   dialect grammars for .cu/.metal/.m, but a single plain parse) and export it.
2) lib/scan_worker.js: use parseTreeFast.
Exact-anchor patch, idempotent; backups *.bak-fastparse-20261119."""
import os, sys, shutil

L = "/tank/projects/mcp-sandbox-public/tools/master-architect/lib"

def patch(path, edits, marker):
    t = open(path, encoding="utf-8").read()
    if marker in t:
        print("already applied:", path); return
    for old, new in edits:
        n = t.count(old)
        if n != 1:
            sys.exit(f"ANCHOR FAIL ({n}x) in {path}: {old[:70]!r}")
        t = t.replace(old, new)
    bak = path + ".bak-fastparse-20261119"
    if not os.path.exists(bak):
        shutil.copy2(path, bak)
    tmp = path + ".tmp_patch"
    open(tmp, "w", encoding="utf-8").write(t)
    os.replace(tmp, path)
    print("patched:", path)

patch(f"{L}/segmenter.js", [
("\n\nfunction resetSegIds() { _segId = 0; }\n",
 "\n// FASTPARSE_20261119: the scan's parse. Same grammar choice as parseTreeAsync (dialect\n"
 "// grammars by extension), but ONE plain parse: no macro-masking search. The scan only\n"
 "// needs the map (segments for topology/search, imports); read_file segments with the\n"
 "// full masking when a file is opened. llama.cpp: segments identical in 97% of C/C++\n"
 "// files, 10x faster.\n"
 "function parseTreeFast(content, language, filePath) {\n"
 "  if (['plaintext', 'markdown', 'json', 'yaml', 'toml', 'ini', 'env'].includes(language)) {\n"
 "    return { tree: null, rootNode: null, hasParseErrors: false, plaintext: true };\n"
 "  }\n"
 "  const parser = grammarParser(filePath, language) || getParser(language);\n"
 "  if (!parser) {\n"
 "    throw new Error(`No tree-sitter parser available for language: ${language}.`);\n"
 "  }\n"
 "  const tree = parser.parse(content);\n"
 "  return { tree, rootNode: tree.rootNode, hasParseErrors: tree.rootNode.hasError };\n"
 "}\n"
 "\n\nfunction resetSegIds() { _segId = 0; }\n"),
("  parseTreeAsync,\n", "  parseTreeAsync,\n  parseTreeFast,\n"),
], "FASTPARSE_20261119")

patch(f"{L}/scan_worker.js", [
("import { parseTreeAsync } from './segmenter.js';",
 "import { parseTreeFast } from './segmenter.js';   // FASTPARSE_20261119: one plain parse per file"),
("        const { rootNode } = await parseTreeAsync(content, job.language, job.absPath);",
 "        const { rootNode } = parseTreeFast(content, job.language, job.absPath);"),
], "FASTPARSE_20261119")
