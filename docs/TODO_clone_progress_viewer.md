# TODO (later): progress viewer for git clone + architect scan

Noted 2026-11-02. Not started.

## Problem
- After `git clone` the architect scan runs automatically. For big repos the git tool replies at once but its
  description tells the agent to "check with action job every few seconds" -> the agent keeps polling, burning
  context and time, and the user sees nothing.

## Goal
- The agent starts clone + scan and **disengages** (ends its turn).
- The **user** sees a live progress bar in the chat: phase (cloning -> scanning), percentage, files done / total,
  current file, **total elapsed time** (+ estimate of remaining time).
- When it reaches 100% the user tells the agent "done, check it"; the agent calls `job` once for the final result.

## How (same pattern as the Runway MCP connector)
Runway's get_task description: "Generation tools return immediately with a task ID. If an inline viewer rendered,
do not poll; the viewer updates itself." -> MCP Apps (interactive UI rendered inline in the chat):
1. `git clone` starts ONE background job (clone + scan) and returns immediately with a job id.
2. The tool declares a UI resource in its metadata (e.g. `ui://sandbox/job`): a small HTML viewer.
3. The client renders the viewer inline, passes it the job id; the viewer calls the `job` status tool itself
   (through the client bridge) every ~2 s and draws the bar; at the end it shows the summary
   (files, project name, validation errors).
4. Tool description: "If the viewer rendered, do NOT poll; tell the user to say when it's done."
   (Models follow the description - as long as it says "poll", they poll.)
5. Fallback for clients without MCP Apps: `job` still returns the same status as text.

## Status the job should record
- phase (listing -> cloning -> scanning/parsing -> linking -> validating -> done)
- files done / total (or bytes for very uneven files), current file
- start time -> elapsed; rate so far -> remaining estimate
- errors / files queued for later (large files are streamed last, one at a time)
# TODO (later): live code map — watch the agent work

Noted 2026-11-02. Not started. Same delivery as the progress viewer (MCP Apps inline viewer + a standalone page
`/live/<session>` with a per-session token). An earlier attempt at a graph view did not look good -> it must be
**presentable** (it is meant to draw attention: demo video, X, LinkedIn).

## What it shows
- The architect's map: projects -> files -> segments, with the data-flow links it already knows
  (-> uses / <- used by, databases, servers).
- Live: the node being READ glows, the node being EDITED pulses (other colour), a fading trail shows the path
  (project -> file -> segment). Save results flash green (L3) / amber (L2) / red (failed).
- Code state: colour by validation level, grey for [off] code; during a post-clone scan the nodes light up one
  by one (doubles as the progress bar).

## Visual metaphor: his own "galaxy / solar system" model (fs engine design)
- one project = a solar system: core modules/engines in the centre, files orbiting by how connected they are;
  several projects = a galaxy, centred on the shared infra (hardware, servers, ZFS).
- the camera follows the agent: galaxy view -> zooms into the system -> into the file it is touching.

## Why the earlier attempt looked bad (avoid)
- force-directed "hairball": every edge drawn, nodes jittering forever -> use a STABLE precomputed layout
  (hierarchical / radial / circle-packing), never re-layout while the agent works;
- all edges at once -> show edges only for the focused node and its neighbours; bundle the rest;
- label soup -> labels only on hover / focus / the current path; level-of-detail by zoom;
- default colours -> dark theme, one small palette (state colours only), soft glow, smooth 60 fps transitions.

## Data / tech
- every read_file / edit call emits an event (session, coordinate, action, result) -> SSE or WebSocket;
- big repos (thousands of files): file level grouped by folder, segments only when zoomed in;
- candidates: WebGL renderer (sigma.js / deck.gl / PixiJS) for smooth large graphs; d3 only for layout math.
## Reference: Graphify (corti.com article, 2 Nov 2026) - eye candy, not useful
https://corti.com/graphify-bringing-knowledge-graphs-to-ai-assisted-engineering/ - tree-sitter -> NetworkX graph,
Leiden communities, graph.html. Read-only (no editing / validation). Their screenshot (1885 nodes, 3616 edges,
92 communities) is a pretty starfield but tells you nothing: one force-directed cloud, communities overlap.
- KEEP the look: dark background, thin semi-transparent edges, one colour per community, side panel
  (search, node info: type / community / degree / neighbours, stats footer).
- FIX what makes it useless:
  - **Leiden community detection** -> each community gets its OWN region (its own solar system), separated
    in space; only a few bundled edges between systems;
  - **god nodes** (highest degree) = the stars: node size by degree, labels on the stars only, the rest on
    hover / zoom;
  - and what they cannot show at all: the agent moving live (glow = reading, pulse = editing, fading trail).
## Target look: separated clusters + edge bundling (second reference image, 2 Nov 2026)
- each cluster in its own region; edges between clusters bundled into narrow "waists" (hourglass roads),
  colour blending from one cluster's colour to the other's; node size varies; ONE label per cluster,
  written as a coordinate (fits the architect's coordinates, e.g. `e.h`).

## Galaxy design (his idea, 2 Nov 2026)
Rule: the codebase's purpose is the black hole and **everything else is a peripheral to it** - e.g. for an MCP
codebase the MCP is the black hole; tools, engines, DBs, servers orbit it as systems.
| galaxy | code |
|---|---|
| supermassive black hole (centre) | the codebase's core, e.g. for an MCP codebase: the MCP server itself |
| suns | the central file of each module / tool (highest-degree "god node"), e.g. read_file, master_architect, web_skeleton, git |
| planets | the files each sun needs / that need it |
| moons | segments (functions / classes) of a file, shown when zoomed in |
| orbit distance | coupling strength to the sun (more links = closer) |
| dust (hidden) | below the significance filter - keeps it from becoming a hairball |
- solar systems rotate around the black hole, planets around their sun: deterministic orbits (fixed radius,
  constant angular speed) - no physics simulation, no jitter, same repo always looks the same;
- rotation slows / freezes on hover and when the camera follows the agent into a system (readable labels);
- the agent = a comet (bright point + tail) flying black hole -> sun -> planet -> moon as it navigates;
- validation as colour: healthy bodies glow, failed ones red, [off] code grey.



