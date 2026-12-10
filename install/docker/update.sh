#!/bin/sh
# Retirement & Tax Planner: update the Docker install. Backs up planner.db first (keeps the last 3).
set -eu

DIR="${HOME}/RetirementPlanner"
URL="http://127.0.0.1:8080"

if [ ! -f "$DIR/compose.yaml" ]; then
    echo "No install found in $DIR. Run install.sh first." >&2
    exit 1
fi
cd "$DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$DIR/backups/$STAMP"
mkdir -p "$BACKUP"
# Stop briefly so the database file is consistent, copy it out of the volume, then carry on.
docker compose stop
CID="$(docker compose ps -a -q planner)"
docker cp "$CID:/data/planner.db" "$BACKUP/planner.db"
for ext in -wal -shm; do
    docker cp "$CID:/data/planner.db$ext" "$BACKUP/planner.db$ext" 2>/dev/null || true
done
echo "Backed up your data to $BACKUP"

# Keep only the 3 newest backups.
ls -1d "$DIR"/backups/*/ 2>/dev/null | sort -r | tail -n +4 | while read -r old; do
    rm -rf "$old"
done

docker compose pull
docker compose up -d
docker image prune -f >/dev/null

i=0
until curl -fsS "$URL/api/health" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -gt 60 ]; then
        echo "The app did not answer after 2 minutes. Check: cd $DIR && docker compose logs" >&2
        exit 1
    fi
    sleep 2
done
echo
echo "Updated. To roll back, restore planner.db from $BACKUP and pin RP_TAG to an earlier image tag."
