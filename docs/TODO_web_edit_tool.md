# TODO: web_edit — a new tool for editing local web pages while seeing them

Status: rough blueprint, not started (7 Nov 2026).

## Idea
read_file opening a local page only sees its code. web_edit lets the model see the page
rendered (locally, project files only) AND edit it, with ONE set of coordinates: the ones
master_architect and read_file already produce for the project's files. It combines what
read_file, master_architect and web_skeleton do into one tool.

## The rule that matters
- web_skeleton stays as it is: a web VIEWING tool with its own ids (e12, from the DOM walker)
  and its own code-block parts (e12.3, from code_view). Those numbers do NOT match read_file /
  master_architect coordinates for the same file.
- web_edit reuses web_skeleton's PARTS (Chrome render, DOM walker, CDP calls, embedder search)
  but none of its numbering.
- Every id in web_edit is exactly the coordinate master_architect/read_file give for that file
  (c.i.3.2.4 = an element in index.html, c.s.31 = a rule in style.css, c.a.7 = a function in
  app.js), so an id can be passed straight to read_file / master_architect with no translation.
- web_edit does NOT run its own parse: it takes the segment tree master_architect/read_file
  already hold for the file (same project scan and store). A separate parse could drift
  (after an edit, or a segmenter version change).

## How the mapping works
1. Source side = master_architect's scan. The map's structure is the file's segment tree; the
   render only adds facts to those segments (visible/hidden, position, size, shown text).
2. Serve the project's files locally (sandbox only). While serving index.html, stamp each
   element's coordinate (from that same scan) as an attribute on its tag in the SERVED copy
   only; the file on disk is never touched. The rendered DOM then carries the coordinates.
3. CSS rules / JS handlers Chrome reports (CDP CSS.getMatchedStylesForNode,
   DOMDebugger.getEventListeners: file + line) are looked up in those files' existing scans
   -> returned as their read_file coordinates.
4. Elements created at runtime by JS have no source tag: shown as [js] ..., pointing to the
   code that created them when Chrome can tell.
5. Edits go through read_file's editor (same validation); after each change web_edit takes the
   updated scan before re-rendering, so coordinates stay in step.

## Actions (draft)
| action | what it does |
|---|---|
| open (project, page) | serve + render; the page map labelled with read_file coordinates |
| read (coordinate) | the segment's code + how it renders (position, size, visible) |
| inspect (coordinate) | CSS rules and JS handlers acting on it, as coordinates in their files |
| edit (coordinate, change) | read_file edit -> validate -> save -> re-render -> only what changed on the page |
| find (context) | meaning + word search on the rendered page, returning coordinates |
| trace | master_architect view: which CSS/JS/images the page uses, what is unused |

## Phases
1. Plain HTML/CSS/JS, local only, inside the sandbox.
2. React/Vue/Vite via the project's dev server + source maps / framework source info
   (React dev builds record each component's file and line).

## First step when this starts
Read how master_architect stores a file's segment tree and how read_file resolves a
coordinate (the store web_edit must read from).
