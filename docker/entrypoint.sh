#!/bin/sh
# Prepares the data folder, then starts the server.
# On the very first start the volume is empty: copy the CSVs that were baked into the image (from the repo's data/).
# Existing files are never overwritten. Set SEED_DATA=0 to start with an empty player list instead.
set -e

DATA="${TEAMBALANCE_DATA_DIR:-/data}"
SEED="${SEED_DIR:-/app/seed}"

mkdir -p "$DATA"
if [ ! -w "$DATA" ]; then
  echo "ERROR: $DATA is not writable by user $(id -u). Use a named volume, or chown the bind-mounted folder to uid $(id -u)." >&2
  exit 1
fi

if [ "${SEED_DATA:-1}" = "1" ]; then
  for f in players.csv settings.csv; do
    if [ ! -e "$DATA/$f" ] && [ -e "$SEED/$f" ]; then
      cp "$SEED/$f" "$DATA/$f"
      echo "first start: seeded $DATA/$f from the image"
    fi
  done
fi

exec "$@"
