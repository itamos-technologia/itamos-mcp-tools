# TODO: let registry scanners see the tools (mcptry ranking) — 2026-11-20

Source: mcptry email 2026-11-16 (Itamos inbox id 283) + listing page
https://mcptry.com/servers/io.github.itamos-technologia/itamos-mcp-tools
Score 59/100, #1249 of 5942 in Developer Tools. Breakdown: works now 30/40, tool quality 0/15,
listing 11/15, verified publisher 5/5, claimed 0/5, speed 0/5, recently updated 3/5.
Last check: "auth required" -> no tool list recorded -> tool quality 0, speed 0.

## 1. Discovery without a token (up to +30)
Today: server-sandbox.js `app.post('/mcp')` (line ~512) calls oauth.authenticate first and
answers EVERY method with oauth.challenge (401) when there is no valid token.
Change: read the JSON-RPC method(s) from req.body first (single or batch).
- initialize, notifications/initialized, ping, tools/list -> answer WITHOUT a token, from a
  list-only McpServer: tool names/descriptions/schemas only. Must NOT create or touch a sandbox
  (loadTools(server, who) is bound to a sandbox owner: add a list-only mode / anonymous loader).
- tools/call (and anything else) without a token -> unchanged 401 challenge.
RISK to test before deploying: some clients only start OAuth when the FIRST request gets 401.
After the change, add the connector fresh in claude.ai and check that sign-in still starts and a
sandbox is created on the first tool call. If not: fall back to unauthenticated discovery only
for clients without an MCP-Protocol session/OAuth support (scanner-like), or drop the change.

## 2. Icon in server.json (+4)
packaging/mcp-registry/server.json: add an icon, republish to the official MCP Registry.

## 3. Claim (+5, badge, downtime alerts) — USER (GitHub sign-in as itamos-technologia)
https://mcptry.com/claim/io.github.itamos-technologia/itamos-mcp-tools

## Also
- My Slop listing https://myslop.shop/a/itamos-mcp-tools — claim by 2026-12-19 or it is removed (user).
- Both listings spell the name "Kostantinos": comes from the GitHub profile name -> fix there.
