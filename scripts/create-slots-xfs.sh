#!/bin/sh
# Create the sandbox slots on an XFS filesystem mounted with project quotas (prjquota): one directory per
# slot, each its own XFS project with a hard size limit. XFS counterpart of create-slots.sh (ZFS datasets).
# The server's startup check accepts either. XFS has no transparent compression, so the ZFS lz4 rule does
# not apply here.
#
# Usage (as root):
#   sudo scripts/create-slots-xfs.sh <slots-dir> [count] [quota] [owner] [project-id-base]
#
#   slots-dir        e.g. /fast/sandboxes (on an XFS filesystem mounted with prjquota; created if missing)
#   count            number of slots, default 500
#   quota            hard size limit per slot (xfs_quota units: 2g, 100g, ...), default 2g
#   owner            user the server runs as, default the user who ran sudo
#   project-id-base  slot N gets project ID base+N, default 10000
#
# Safe to run again: existing slots keep their files; project ID, limit and ownership are (re)applied.
# A different limit for some slots: run it again for those, e.g. slots 1-10 at 100g:
#   sudo scripts/create-slots-xfs.sh /fast/sandboxes 10 100g bncs
set -eu
DIR=${1:?usage: create-slots-xfs.sh <slots-dir> [count] [quota] [owner] [project-id-base]}
COUNT=${2:-500}
QUOTA=${3:-2g}
OWNER=${4:-${SUDO_USER:-root}}
BASE=${5:-10000}

command -v xfs_quota >/dev/null 2>&1 || { echo "xfs_quota not found (apt install xfsprogs)" >&2; exit 1; }
mkdir -p "$DIR"
MNT=$(findmnt -no TARGET --target "$DIR")
FST=$(findmnt -no FSTYPE --target "$DIR")
[ "$FST" = xfs ] || { echo "$DIR is on $FST, not xfs" >&2; exit 1; }
findmnt -no OPTIONS --target "$DIR" | grep -qE 'prjquota|pquota' \
  || { echo "$MNT is not mounted with prjquota" >&2; exit 1; }
chown "$OWNER:$OWNER" "$DIR"

i=1
while [ "$i" -le "$COUNT" ]; do
  slot=$(printf "%s/slot_%03d" "$DIR" "$i")
  id=$((BASE + i))
  mkdir -p "$slot"
  # -s: set the project ID on the directory and everything below it, plus the inherit flag, so new files
  # created later in the slot count against the same project.
  xfs_quota -x -c "project -s -p $slot $id" "$MNT" >/dev/null
  xfs_quota -x -c "limit -p bhard=$QUOTA $id" "$MNT"
  chown -R "$OWNER:$OWNER" "$slot"
  i=$((i + 1))
done
echo "Ready: $COUNT slots under $DIR (XFS project quota $QUOTA each, project IDs $((BASE + 1))..$((BASE + COUNT)), owner $OWNER)."
