#!/bin/sh
set -eu

if [ ! -w "${DATA_DIR}" ]; then
    echo "entrypoint: ${DATA_DIR} is not writable by uid $(id -u); fix the volume ownership (1000:1000)" >&2
    exit 1
fi

# Bring $DATA_DIR/planner.db to the latest schema before serving (idempotent; never drops data).
python -m planner_api.db.migrate

exec uvicorn planner_api.main:app --host 0.0.0.0 --port 8080 --proxy-headers --no-server-header
