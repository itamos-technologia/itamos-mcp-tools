#!/bin/bash
# test_private_git_live.sh — live check of the private git gate on the running server (port 4200), as a caller that is
# NOT on the allowlist (local client without a token -> ip:127.0.0.1 identity). Expected: the clone of the share is
# answered with the "Repository not found" text and the journal shows "[PrivateGit] hidden ...".
set -uo pipefail
U=http://127.0.0.1:4200/mcp
S=$(cat /tank/projects/git-share/.secret)
H=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream')
SID=$(curl -s -D - -o /dev/null "${H[@]}" -X POST $U -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"gate-test","version":"1"}}}' \
      | tr -d '\r' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}')
echo "session: ${SID:-none}"
curl -s -o /dev/null "${H[@]}" -H "mcp-session-id: $SID" -X POST $U -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
echo "-- clone of the private share (must be hidden):"
curl -s "${H[@]}" -H "mcp-session-id: $SID" -X POST $U \
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"git\",\"arguments\":{\"action\":\"clone\",\"url\":\"git://127.0.0.1:9418/$S/tensile-src.git\",\"dir\":\"t\"}}}" \
  | grep -o '"text":"[^"]*"' | head -2
sleep 1
journalctl -u mcp-sandbox-public --since "-20s" --no-pager | grep -E "PrivateGit|Pool\] Assigned" | tail -4
