#!/bin/sh
# The container's disk is empty at every start: bring the databases back first, then run the app
# under Litestream, which copies every change out again.
set -eu
: "${REPLICA_BUCKET:?}" "${REPLICA_ENDPOINT:?}" "${LITESTREAM_ACCESS_KEY_ID:?}" "${LITESTREAM_SECRET_ACCESS_KEY:?}"
for db in prismgeo team; do
  # A failed download stops the start here (set -e); it never leads to an empty database
  litestream restore -if-db-not-exists -if-replica-exists -integrity-check quick "/app/data/$db.db"
  if [ ! -s "/app/data/$db.db" ] && [ "${PRISMGEO_NEW_WORKSPACE:-}" != 1 ]; then
    echo "[start] No copy of $db.db in the bucket. Upload the databases first, or set PRISMGEO_NEW_WORKSPACE=1 for a new workspace." >&2
    exit 1
  fi
done
echo "[start] databases ready"
exec litestream replicate -exec "node --disable-warning=ExperimentalWarning node_modules/next/dist/bin/next start -H 0.0.0.0 -p $PRISMGEO_PORT"
