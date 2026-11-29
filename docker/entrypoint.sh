#!/bin/sh
set -eu

if [ ! -w "${DATA_DIR}" ]; then
    echo "entrypoint: ${DATA_DIR} is not writable by uid $(id -u); fix the volume ownership (1000:1000)" >&2
    exit 1
fi

exec uvicorn planner_api.main:app --host 0.0.0.0 --port 8080 --proxy-headers --no-server-header
