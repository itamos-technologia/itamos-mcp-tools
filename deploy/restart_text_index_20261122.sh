#!/bin/bash
# Install the text-index drop-in and restart the sandbox server (approved 22 Nov 11:08). Checks it comes back.
set -u
D=/etc/systemd/system/mcp-sandbox-public.service.d
sudo -n install -m 644 /tank/projects/mcp-sandbox-public/deploy/zz-text-index-20261122.conf $D/zz-text-index-20261122.conf || exit 1
sudo -n systemctl daemon-reload
echo "env now: $(systemctl show mcp-sandbox-public -p Environment --value | tr ' ' '\n' | grep -E 'ITAMOS_(POINTERS|TEXT_MEANING|SUMMARIZER)' | tr '\n' ' ')"
START=$(date '+%Y-%m-%d %H:%M:%S')
sudo -n systemctl restart mcp-sandbox-public.service
for _ in $(seq 1 30); do systemctl is-active --quiet mcp-sandbox-public && break; sleep 1; done
sleep 5
echo "mcp-sandbox-public: $(systemctl is-active mcp-sandbox-public)"
journalctl -u mcp-sandbox-public --since "$START" --no-pager | grep -iE "error|exception|cannot|failed|listening|ready|started" | head -15 | cut -c1-200
