# TODO: clone + scan progress bar in chat (MCP Apps widget) — user request 2026-11-20

Scope (user): ONE progress bar, the name of the repo being mirrored, its mirroring (clone)
progress, then the scanning progress once mirroring is done. Nothing else (no verification
bar for now).

## Mechanism: MCP Apps (extension io.modelcontextprotocol/ui, SEP-1865) — what Runway uses
- The git tool definition gets `_meta: { ui: { resourceUri: "ui://sandbox/clone-progress.html" } }`.
- The server registers that resource: one self-contained HTML page, MIME `text/html;profile=mcp-app`
  (no external scripts/fonts -> no CSP declarations needed).
- The tool still returns normal text (the model and non-UI clients keep working as today).
- The widget polls a status tool through the host (app -> tools/call) every ~2 s and redraws.
  The status tool is app-only (`_meta.ui.visibility: ["app"]`) so it does not clutter the model's list.
- Implement ALL host lifecycle handlers the ext-apps SDK requires (guides warn that Claude tears
  down the MCP connection after the first result if they are missing). Use the official
  ext-apps client helper inside the page if it can be inlined.

## Data the status tool returns
- repo: name from the clone URL (e.g. "ggml-org/llama.cpp")
- phase: "mirroring" | "scanning" | "done" | "failed"
- mirroring: git's own progress (sandbox_tools/git.js already parses step + pct from --progress)
- scanning: files done / total. Needs a counter in scanProject (first loop files + parsed jobs),
  exposed per sandbox (e.g. job.scanDone / job.scanTotal updated from scan.js via a callback in opts).
- error text on failure

## Widget
- Title line: repo name. One bar: 0-100% mirroring, then resets and fills for scanning
  (label switches "Mirroring…" -> "Scanning 1,234 / 3,053 files" -> "Done: N files").

## Order
After the scan-speed work (parse phase 130 s in the scan vs 18.6 s in the benchmark) and after the
ROCm 10.2 build is past the compiler stage (no heavy tests next to the LLVM/flang phase).
