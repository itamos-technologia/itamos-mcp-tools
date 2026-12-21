#!/usr/bin/env python3
"""Parallel scan parse (2026-11-19): scanProject's per-file parse moves to the shared
worker pool (lib/scan_pool.js + lib/scan_worker.js). The first loop now only files
rows, hashes, clears stale structure and queues a parse job; the jobs run in the
pool (fair share across concurrent scans) and each result is written to the DB on
the main thread exactly as before (same statements, same status rules).
Exact-anchor patch: nothing is written unless every anchor matches once.
Backup: lib/scan.js.bak-parallel-20261119."""
import os, sys

P = "/tank/projects/mcp-sandbox-public/tools/master-architect/lib/scan.js"
t = open(P, encoding="utf-8").read()
if "PARALLEL_SCAN_20261119" in t:
    print("already applied"); sys.exit(0)

edits = []

# 1. import the pool
edits.append((
"import { detectExternalRefs } from './external_detect.js';\n",
"import { detectExternalRefs } from './external_detect.js';\n"
"import { beginScan, endScan, parseInPool } from './scan_pool.js';   // PARALLEL_SCAN_20261119\n"))

# 2. parse block in the first loop -> queue a job
old_parse_start = "      // Parse if supported\n      if (cls.category === 'supported' && content !== null) {\n        try {\n          const parser = await getParser(f.detection.language, f.detection.parserFile);\n"
old_parse_end = "        } catch (err) {\n          updateFileStatus.run('parse_error', 'not_verifiable', fileId);\n          summary.files_errored += 1;\n          content = null;\n        }\n      } else if (cls.category === 'coming_soon') {\n"
i0 = t.find(old_parse_start); i1 = t.find(old_parse_end)
if i0 < 0 or i1 < 0 or t.count(old_parse_start) != 1 or t.count(old_parse_end) != 1 or i1 < i0:
    sys.exit("ANCHOR FAIL: parse block")
old_block = t[i0:i1 + len(old_parse_end)]
new_block = (
"      // Parse if supported. PARALLEL_SCAN_20261119: the parse runs in the shared\n"
"      // worker pool after this loop (lib/scan_pool.js); here only queue the job.\n"
"      if (cls.category === 'supported' && content !== null) {\n"
"        content = null;   // the worker reads the file itself\n"
"        parseJobs.push({ fileId, fileAddr, absPath: f.absPath, language: f.detection.language, parserFile: f.detection.parserFile });\n"
"      } else if (cls.category === 'coming_soon') {\n")
edits.append((old_block, new_block))

# 3. declare the job list before the loop
edits.append((
"    for (const f of files) {\n      await releaseParseMemory();   // free the previous file's tree (see releaseParseMemory)\n",
"    const parseJobs = [];   // PARALLEL_SCAN_20261119: filled by the loop, parsed in the pool after it\n"
"    for (const f of files) {\n      await releaseParseMemory();   // free the previous file's tree (see releaseParseMemory)\n"))

# 4. run the jobs before the second pass, writing results exactly as the old inline code did
edits.append((
"    // ── Second pass: resolve imports + record db connections ──\n",
"    // ── Parallel parse (PARALLEL_SCAN_20261119) ──\n"
"    // Same writes and status rules as the former inline parse; only the parse\n"
"    // itself runs in worker threads. Results are written as they arrive.\n"
"    {\n"
"      const scanKey = `${userId}:${projectId}:${startMs}`;\n"
"      const writeModules = db.transaction((fileId, fileAddr, modules) => {\n"
"        modules.forEach((mod, modIdx) => {\n"
"          const modAddr = `${fileAddr}.${modIdx + 1}`;\n"
"          const mr = insertModule.run(fileId, modAddr, mod.name, mod.kind, mod.line_start, mod.line_end);\n"
"          const modId = mr.lastInsertRowid;\n"
"          (mod.methods || []).forEach((m, mIdx) => {\n"
"            insertMethod.run(modId, `${modAddr}.${mIdx + 1}`, m.name, m.kind, m.line_start, m.line_end);\n"
"          });\n"
"        });\n"
"      });\n"
"      beginScan(scanKey);\n"
"      try {\n"
"        await Promise.all(parseJobs.map(async (j) => {\n"
"          const res = await parseInPool(scanKey, j);\n"
"          const fileId = j.fileId;\n"
"          if (res.error || res.noParser) {\n"
"            updateFileStatus.run('parse_error', 'not_verifiable', fileId);\n"
"            summary.files_errored += 1;\n"
"            return;\n"
"          }\n"
"          if (res.externalRefs && res.externalRefs.length) externalRefsByFile.set(fileId, res.externalRefs);\n"
"          const analysis = res.analysis;\n"
"          if (analysis.parse_error) {\n"
"            updateFileStatus.run('parse_error', 'not_verifiable', fileId);\n"
"            summary.files_errored += 1;\n"
"            return;\n"
"          }\n"
"          writeModules(fileId, j.fileAddr, analysis.modules);\n"
"          if (analysis.imports.length > 0 || analysis.databases.length > 0 ||\n"
"              analysis.sql_queries.length > 0 || analysis.lmdb_subdbs.length > 0 ||\n"
"              analysis.dynamic_loads.length > 0 || externalRefsByFile.has(fileId)) {\n"
"            const parser = await getParser(j.language, j.parserFile);\n"
"            pendingResolution.set(fileId, {\n"
"              imports: analysis.imports, databases: analysis.databases,\n"
"              sql_queries: analysis.sql_queries, lmdb_subdbs: analysis.lmdb_subdbs,\n"
"              dynamic_loads: analysis.dynamic_loads,\n"
"              parserResolveImport: parser && parser.resolveImport,\n"
"              parserIsLocalModule: parser && parser.isLocalModule,\n"
"              fromAbsFile: j.absPath,\n"
"            });\n"
"          }\n"
"          summary.files_parsed += 1;\n"
"        }));\n"
"      } finally {\n"
"        endScan(scanKey);\n"
"      }\n"
"    }\n\n"
"    // ── Second pass: resolve imports + record db connections ──\n"))

for old, new in edits:
    n = t.count(old)
    if n != 1:
        sys.exit(f"ANCHOR FAIL ({n}x): {old[:80]!r}")
    t = t.replace(old, new)
tmp = P + ".tmp_patch"
open(tmp, "w", encoding="utf-8").write(t)
os.replace(tmp, P)
print("parallel scan applied:", P)
