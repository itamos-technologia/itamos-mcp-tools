#!/usr/bin/env python3
"""Pool default 16 threads (60 measured slower than 8: SMT/cache/memory contention on the
7551) and largest files first (the scan cannot end before its slowest file; starting the
big ones first overlaps them with the many small ones). Exact-anchor, idempotent."""
import os, sys
L = "/tank/projects/mcp-sandbox-public/tools/master-architect/lib"

def patch(path, edits, marker):
    t = open(path, encoding="utf-8").read()
    if marker in t:
        print("already applied:", path); return
    for old, new in edits:
        n = t.count(old)
        if n != 1: sys.exit(f"ANCHOR FAIL ({n}x) in {path}: {old[:70]!r}")
        t = t.replace(old, new)
    tmp = path + ".tmp_patch"; open(tmp, "w", encoding="utf-8").write(t); os.replace(tmp, path)
    print("patched:", path)

patch(f"{L}/scan_pool.js", [
("const MAX = Math.max(1, Number(process.env.SCAN_POOL_MAX) || Math.max(1, os.cpus().length - 4));",
 "// POOL16_20261119: default 16. Measured on llama.cpp: 8 workers 83 s, 60 workers 102 s (the same\n"
 "// files took ~6x longer each at 60: SMT, cache and memory contention). SCAN_POOL_MAX overrides.\n"
 "const MAX = Math.max(1, Number(process.env.SCAN_POOL_MAX) || Math.min(16, Math.max(1, os.cpus().length - 4)));"),
], "POOL16_20261119")

patch(f"{L}/scan.js", [
("        parseJobs.push({ fileId, fileAddr, absPath: f.absPath, language: f.detection.language, parserFile: f.detection.parserFile });",
 "        parseJobs.push({ fileId, fileAddr, absPath: f.absPath, language: f.detection.language, parserFile: f.detection.parserFile, byteSize });"),
("      beginScan(scanKey);\n",
 "      parseJobs.sort((a, b) => b.byteSize - a.byteSize);   // LARGESTFIRST_20261119: big files start first\n"
 "      beginScan(scanKey);\n"),
], "LARGESTFIRST_20261119")
