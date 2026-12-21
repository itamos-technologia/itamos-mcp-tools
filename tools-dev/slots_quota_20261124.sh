#!/bin/bash
# SLOTS10_20261124 (Konstantinos): 10 sandbox slots, 100 GB each (1 TB / 10). The quota is live at once;
# the slot count (SANDBOX_TOTAL_SLOTS=10) takes effect at the next service restart.
# Previous state: 500 slots, quota 2G each (recorded below before the change).
set -u
echo "pool: $(zfs list -H -o name,used,avail fast 2>&1)"
echo "before:"; zfs list -H -o name,quota -r fast/sandboxes | head -11
for i in $(seq 1 10); do
  ds=$(printf "fast/sandboxes/slot_%03d" "$i")
  sudo -n zfs set quota=100G "$ds" 2>&1 | head -2 || true
done
echo "after:"; zfs list -H -o name,quota,avail -r fast/sandboxes | sed -n 1,12p
