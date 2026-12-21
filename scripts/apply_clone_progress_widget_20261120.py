#!/usr/bin/env python3
"""Clone progress widget (MCP Apps), 2026-11-20. One bar: repo name, mirroring, then scanning.
- sandbox_tools/git.js: job.repo, scan progress counters, structuredContent on every job report,
  _meta.ui.resourceUri on the tool.
- server-sandbox.js: tool _meta passed to registerTool; ui://itamos-sandbox/clone-progress.html
  registered (text/html;profile=mcp-app, from ui/clone-progress.html); scanRepo forwards onProgress.
- tools/master-architect/lib/scan.js: opts.onProgress('map'|'parse', done, total).
Exact-anchor, idempotent; backups *.bak-progress-20261120."""
import os, sys, shutil
R = "/tank/projects/mcp-sandbox-public"

def patch(path, edits, marker):
    t = open(path, encoding="utf-8").read()
    if marker in t:
        print("already applied:", path); return
    for old, new in edits:
        n = t.count(old)
        if n != 1: sys.exit(f"ANCHOR FAIL ({n}x) in {path}: {old[:80]!r}")
        t = t.replace(old, new)
    bak = path + ".bak-progress-20261120"
    if not os.path.exists(bak): shutil.copy2(path, bak)
    tmp = path + ".tmp_patch"; open(tmp, "w", encoding="utf-8").write(t); os.replace(tmp, path)
    print("patched:", path)

# ── git.js ──
patch(f"{R}/sandbox_tools/git.js", [
("function startCloneJob(sandboxDir, url, dest, label, scanLabel, ctx) {\n  const job = { phase: 'cloning', step: 'Starting', pct: null, started: Date.now(), label, result: null, error: null };\n",
 "// PROGRESS_WIDGET_20261120: \"owner/repo\" (or the last path part) for the progress widget\n"
 "function repoName(url) {\n"
 "  const s = String(url).replace(/\\.git$/i, '').replace(/\\/+$/, '');\n"
 "  const m = s.match(/[:/]([^/:]+\\/[^/:]+)$/);\n"
 "  return m ? m[1] : s.split(/[/:]/).pop();\n"
 "}\n\n"
 "function startCloneJob(sandboxDir, url, dest, label, scanLabel, ctx) {\n"
 "  const job = { phase: 'cloning', step: 'Starting', pct: null, started: Date.now(), label, result: null, error: null,\n"
 "                repo: repoName(url), scanStage: null, scanDone: 0, scanTotal: 0, files: 0 };\n"),
("const info = await ctx.scanRepo(dest);",
 "const info = await ctx.scanRepo(dest, (stage, done, total) => { job.scanStage = stage; job.scanDone = done; job.scanTotal = total; });"),
("          if (info.ok) {\n",
 "          if (info.ok) {\n            job.files = info.files_total || 0;\n"),
("  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: hidePaths(text, sandboxDir) }] };\n}",
 "  // structuredContent: read by the clone progress widget (ui://itamos-sandbox/clone-progress.html)\n"
 "  const structuredContent = {\n"
 "    repo: job.repo, phase: job.phase, step: job.step, pct: job.pct,\n"
 "    scanStage: job.scanStage, scanDone: job.scanDone, scanTotal: job.scanTotal, files: job.files,\n"
 "    seconds: since(job.started),\n"
 "    ...(job.phase === 'failed' ? { error: hidePaths(explainCloneError(job.error), sandboxDir) } : {}),\n"
 "  };\n"
 "  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: hidePaths(text, sandboxDir) }], structuredContent };\n}"),
("        return { content: [{ type: 'text', text: `Clone started and running in the background. ${report.content[0].text}` }] };",
 "        return { content: [{ type: 'text', text: `Clone started and running in the background. ${report.content[0].text}` }], structuredContent: report.structuredContent };"),
("  name: 'git',\n",
 "  name: 'git',\n"
 "  // PROGRESS_WIDGET_20261120: MCP Apps hosts render this view for git calls (one progress bar)\n"
 "  _meta: { ui: { resourceUri: 'ui://itamos-sandbox/clone-progress.html' } },\n"),
], "PROGRESS_WIDGET_20261120")

# ── server-sandbox.js ──
patch(f"{R}/server-sandbox.js", [
("async function scanRepo(dir, ctx, runCtx) {\n  const { scanProject } = await import('./tools/master-architect/lib/scan.js');\n  return globalThis.__sandboxCtx.run(runCtx, () => scanProject(dir));\n}",
 "async function scanRepo(dir, ctx, runCtx, onProgress) {\n"
 "  const { scanProject } = await import('./tools/master-architect/lib/scan.js');\n"
 "  return globalThis.__sandboxCtx.run(runCtx, () => scanProject(dir, undefined, { onProgress }));\n"
 "}\n\n"
 "// PROGRESS_WIDGET_20261120: the clone progress view (MCP Apps, text/html;profile=mcp-app).\n"
 "const CLONE_PROGRESS_URI = 'ui://itamos-sandbox/clone-progress.html';\n"
 "let _cloneProgressHtml = null;\n"
 "function registerUiResources(server) {\n"
 "  try {\n"
 "    if (_cloneProgressHtml === null) _cloneProgressHtml = fs.readFileSync(path.join(__dirname, 'ui', 'clone-progress.html'), 'utf8');\n"
 "    server.registerResource('clone-progress', CLONE_PROGRESS_URI,\n"
 "      { title: 'Clone progress', description: 'Progress bar of a git clone and the scan that follows', mimeType: 'text/html;profile=mcp-app' },\n"
 "      async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: _cloneProgressHtml,\n"
 "                                    _meta: { ui: { prefersBorder: true } } }] }));\n"
 "  } catch (e) {\n"
 "    console.warn(`[UI] clone progress view not registered: ${e.message}`);\n"
 "  }\n"
 "}"),
("        ctx.scanRepo = (dir) => scanRepo(dir, ctx, runCtx);",
 "        ctx.scanRepo = (dir, onProgress) => scanRepo(dir, ctx, runCtx, onProgress);"),
("      if (tool.inputSchema) {\n        server.registerTool(tool.name, { description: tool.description || '', inputSchema: tool.inputSchema }, callback);\n      } else {\n        server.tool(tool.name, tool.description || '', tool.schema || {}, callback);\n      }",
 "      // PROGRESS_WIDGET_20261120: a tool's _meta (e.g. ui.resourceUri for MCP Apps) is passed through.\n"
 "      const meta = tool._meta ? { _meta: tool._meta } : {};\n"
 "      if (tool.inputSchema) {\n"
 "        server.registerTool(tool.name, { description: tool.description || '', inputSchema: tool.inputSchema, ...meta }, callback);\n"
 "      } else if (tool._meta) {\n"
 "        server.registerTool(tool.name, { description: tool.description || '', inputSchema: tool.schema || {}, ...meta }, callback);\n"
 "      } else {\n"
 "        server.tool(tool.name, tool.description || '', tool.schema || {}, callback);\n"
 "      }"),
("    await loadTools(server, who);\n",
 "    await loadTools(server, who);\n    registerUiResources(server);\n"),
], "PROGRESS_WIDGET_20261120")

# ── scan.js ──
patch(f"{R}/tools/master-architect/lib/scan.js", [
("      summary.files_total += 1;\n      const cls = classifyForDb(f.detection);\n",
 "      summary.files_total += 1;\n"
 "      // PROGRESS_WIDGET_20261120: mapping progress for the clone progress view\n"
 "      if (opts.onProgress && (summary.files_total % 50 === 0 || summary.files_total === files.length)) {\n"
 "        try { opts.onProgress('map', summary.files_total, files.length); } catch {}\n"
 "      }\n"
 "      const cls = classifyForDb(f.detection);\n"),
("      beginScan(scanKey);\n",
 "      let _pd = 0;   // PROGRESS_WIDGET_20261120: parse progress\n"
 "      if (opts.onProgress) { try { opts.onProgress('parse', 0, parseJobs.length); } catch {} }\n"
 "      beginScan(scanKey);\n"),
("          const res = await parseInPool(scanKey, j);\n",
 "          const res = await parseInPool(scanKey, j);\n"
 "          _pd++;\n"
 "          if (opts.onProgress && (_pd % 20 === 0 || _pd === parseJobs.length)) { try { opts.onProgress('parse', _pd, parseJobs.length); } catch {} }\n"),
], "PROGRESS_WIDGET_20261120")
