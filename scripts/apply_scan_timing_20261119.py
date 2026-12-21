#!/usr/bin/env python3
"""Phase timing for scanProject, printed to stderr only with SCAN_TIMING=1 (debug aid).
Exact-anchor, idempotent."""
import os, sys
P = "/tank/projects/mcp-sandbox-public/tools/master-architect/lib/scan.js"
t = open(P, encoding="utf-8").read()
if "SCANTIMING_20261119" in t:
    print("already applied"); sys.exit(0)
edits = [
("    const parseJobs = [];   // PARALLEL_SCAN_20261119: filled by the loop, parsed in the pool after it\n",
 "    const parseJobs = [];   // PARALLEL_SCAN_20261119: filled by the loop, parsed in the pool after it\n"
 "    const _tm = process.env.SCAN_TIMING === '1' ? (k) => console.error(`[scan-timing] ${k} ${Date.now() - startMs} ms`) : () => {};   // SCANTIMING_20261119\n"
 "    _tm('loop-start');\n"),
("      parseJobs.sort((a, b) => b.byteSize - a.byteSize);   // LARGESTFIRST_20261119: big files start first\n",
 "      _tm(`loop-done jobs=${parseJobs.length}`);\n"
 "      parseJobs.sort((a, b) => b.byteSize - a.byteSize);   // LARGESTFIRST_20261119: big files start first\n"),
("      } finally {\n        endScan(scanKey);\n      }\n    }\n",
 "      } finally {\n        endScan(scanKey);\n      }\n      _tm('parse-done');\n    }\n"),
("    // ── Re-link unchanged files ──\n",
 "    _tm('imports-done');\n    // ── Re-link unchanged files ──\n"),
("    // ── Finalise scan record ──\n",
 "    _tm('relink+gc-done');\n    // ── Finalise scan record ──\n"),
]
for old, new in edits:
    n = t.count(old)
    if n != 1: sys.exit(f"ANCHOR FAIL ({n}x): {old[:70]!r}")
    t = t.replace(old, new)
tmp = P + ".tmp_patch"; open(tmp, "w", encoding="utf-8").write(t); os.replace(tmp, P)
print("scan timing added")
