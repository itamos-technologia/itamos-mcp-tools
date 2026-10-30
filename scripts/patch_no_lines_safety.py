#!/usr/bin/env python3
# Small models trained on shell workflows reach for line numbers (sed habit) and plan defensively around breaking
# files. Ornith looped for 6,000+ tokens without acting. So:
# - line numbers leave everything the model sees except search results (reads, file maps, save answers); the tool
#   still uses them internally (indentation), the final answer simply drops them;
# - the description says the safeguards exist (validation before save, nothing saved on failure, undo) and that
#   line numbers only appear in search results, to match bug reports; every action uses coordinates.
import sys, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / "sandbox_tools/lib/edit_flow.js"
s = p.read_text()
if "stripLines" in s:
    print("already patched"); sys.exit(0)
def rep(old, new):
    global s
    if s.count(old) != 1:
        print("ERROR anchor", s.count(old), repr(old[:100])); sys.exit(1)
    s = s.replace(old, new)

rep("export function withEditFlow(inner) {\n",
r"""// What the model sees carries no line numbers outside search results: it works by coordinates only.
// (Line ranges stay available inside the tool, e.g. for indentation; only the final answer drops them.)
function stripLines(res) {
  const obj = parse(res);
  if (!obj || typeof obj !== 'object' || obj.search !== undefined) return res;   // search keeps "line N"
  const scrub = (v) => {
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === 'lines' || k === 'line_count' || k === 'start_line' || k === 'end_line') continue;
        o[k] = scrub(x);
      }
      return o;
    }
    if (typeof v === 'string') return v.replace(/\s+\(lines? \d+(?:-\d+)?\)/g, '').replace(/\s+\(\d+-\d+\)/g, '');
    return v;
  };
  const out = scrub(obj);
  for (const k of ['segments', 'structure']) {   // file map lines like "31  function contacts  (19-57)  [12 parts]"
    if (Array.isArray(out[k])) out[k] = out[k].map((x) => (typeof x === 'string' ? x.replace(/\s+\(\d+-\d+\)/, '') : x));
  }
  return wrap(out);
}

export function withEditFlow(inner) {
""")
rep("      return guard(ctx, a, res);\n", "      return guard(ctx, a, stripLines(res));\n")
rep("  'path is always a project name. undo=true reverts the last saved change, undo=<1-10> that many. trace=true: what a file connects to, or a project data-flow map.';\n",
    "  'You cannot break a file: every change is validated before it is saved, a failing change saves nothing, and undo reverts saved changes. ' +\n"
    "  'So do not plan around mistakes: open the segment, send the change, read the answer. ' +\n"
    "  'Every action uses coordinates; line numbers appear only in search results, to match a bug report or stack trace to a coordinate. ' +\n"
    "  'path is always a project name. undo=true reverts the last saved change, undo=<1-10> that many. trace=true: what a file connects to, or a project data-flow map.';\n")
p.write_text(s)
print("patched", p)
