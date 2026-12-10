#!/bin/sh
# Retirement & Tax Planner: update the Docker install.
#
#   sh update.sh [--channel stable|latest]
#
# stable (default) follows releases that were verified; latest follows every build. The channel is
# remembered as RP_TAG in the .env file next to compose.yaml; an RP_TAG that is neither (for example
# a version number you pinned) is left alone.
#
# Steps: copy planner.db out of the volume (the 3 newest copies are kept; if the copy fails nothing
# is changed), pull and start the new image, wait up to 90 s for it to answer. If it does not, the
# backup is restored and the previous image is started again. Everything is logged to update.log.
set -eu

DIR="${HOME}/RetirementPlanner"
URL="http://127.0.0.1:8080"
IMAGE="ghcr.io/coryisakson/retirementplanner"
LOG="$DIR/update.log"
TIMEOUT="${RP_HEALTH_TIMEOUT:-90}"
POLL="${RP_POLL_SECONDS:-2}"
CHANNEL=""

usage() {
    echo "usage: update.sh [--channel stable|latest]" >&2
}

while [ $# -gt 0 ]; do
    case "$1" in
        --channel)
            [ $# -ge 2 ] || { usage; exit 2; }
            CHANNEL="$2"
            shift 2
            ;;
        --channel=*)
            CHANNEL="${1#--channel=}"
            shift
            ;;
        -h | --help)
            usage
            exit 0
            ;;
        *)
            usage
            exit 2
            ;;
    esac
done
case "$CHANNEL" in
    "" | stable | latest) ;;
    *)
        echo "Unknown channel '$CHANNEL'. Use stable or latest." >&2
        exit 2
        ;;
esac

if [ ! -f "$DIR/compose.yaml" ]; then
    echo "No install found in $DIR. Run install.sh first." >&2
    exit 1
fi
cd "$DIR"

log() {
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"
}

env_get() {
    [ -f "$DIR/.env" ] || return 0
    sed -n "s/^$1=//p" "$DIR/.env" | tail -n 1
}

env_set() {
    tmp="$DIR/.env.tmp"
    if [ -f "$DIR/.env" ]; then
        grep -v "^$1=" "$DIR/.env" > "$tmp" || true
    else
        : > "$tmp"
    fi
    printf '%s=%s\n' "$1" "$2" >> "$tmp"
    mv "$tmp" "$DIR/.env"
}

app_version() {
    v="$(curl -fsS --max-time 5 "$URL/api/version" 2>/dev/null | sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p')" || v=""
    printf '%s' "${v:-unknown}"
}

wait_healthy() {
    i=0
    max=$((TIMEOUT / POLL))
    until curl -fsS --max-time 3 "$URL/api/health" > /dev/null 2>&1; do
        i=$((i + 1))
        if [ "$i" -ge "$max" ]; then
            return 1
        fi
        sleep "$POLL"
    done
}

if ! command -v docker > /dev/null 2>&1 || ! docker info > /dev/null 2>&1; then
    log "Docker is not available or not running; nothing was changed."
    exit 1
fi

OLD_TAG="$(env_get RP_TAG)"
OLD_TAG="${OLD_TAG:-stable}"
if [ -n "$CHANNEL" ]; then
    NEW_TAG="$CHANNEL"
else
    case "$OLD_TAG" in
        stable | latest) NEW_TAG="$OLD_TAG" ;;
        *)
            log "RP_TAG is pinned to $OLD_TAG, so nothing was updated. Run: sh update.sh --channel stable"
            exit 0
            ;;
    esac
fi

OLD_VERSION="$(app_version)"
CID="$(docker compose ps -a -q planner 2> /dev/null || true)"
PREV_ID=""
if [ -n "$CID" ]; then
    PREV_ID="$(docker inspect --format '{{.Image}}' "$CID" 2> /dev/null || true)"
fi
log "Update started: channel $NEW_TAG, running version $OLD_VERSION"

env_set RP_TAG "$NEW_TAG"
if ! docker compose pull >> "$LOG" 2>&1; then
    env_set RP_TAG "$OLD_TAG"
    log "Could not download the new image; nothing was changed. See $LOG"
    exit 1
fi

# Stop briefly so the database file is consistent, then copy it out of the volume.
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$DIR/backups/$STAMP"
mkdir -p "$BACKUP"
docker compose stop >> "$LOG" 2>&1 || true
CID="$(docker compose ps -a -q planner 2> /dev/null || true)"
if [ -z "$CID" ] || ! docker cp "$CID:/data/planner.db" "$BACKUP/planner.db" >> "$LOG" 2>&1 || [ ! -s "$BACKUP/planner.db" ]; then
    rm -rf "$BACKUP"
    env_set RP_TAG "$OLD_TAG"
    docker compose start >> "$LOG" 2>&1 || true
    log "Backup failed, so nothing was updated. Your data is untouched."
    exit 1
fi
for ext in -wal -shm; do
    docker cp "$CID:/data/planner.db$ext" "$BACKUP/planner.db$ext" > /dev/null 2>&1 || true
done
log "Backed up your data to $BACKUP"

# Keep only the 3 newest backups.
ls -1d "$DIR"/backups/*/ 2> /dev/null | sort -r | tail -n +4 | while read -r old; do
    rm -rf "$old"
done

docker compose up -d >> "$LOG" 2>&1 || true
if wait_healthy; then
    NEW_VERSION="$(app_version)"
    docker image prune -f > /dev/null 2>&1 || true
    log "Updated: $OLD_VERSION -> $NEW_VERSION (channel $NEW_TAG)"
    exit 0
fi

# Not healthy: put the old image and the backed-up data back.
log "The new version did not answer within ${TIMEOUT}s. Rolling back to $OLD_VERSION."
docker compose stop >> "$LOG" 2>&1 || true
case "$OLD_VERSION" in
    [0-9]*.[0-9]*.[0-9]*) PREV_TAG="$OLD_VERSION" ;;
    *) PREV_TAG="previous" ;;
esac
if [ -n "$PREV_ID" ] && docker tag "$PREV_ID" "$IMAGE:$PREV_TAG" >> "$LOG" 2>&1; then
    env_set RP_TAG "$PREV_TAG"
else
    env_set RP_TAG "$OLD_TAG"
fi
docker compose run --rm --no-deps --entrypoint sh planner -c 'rm -f /data/planner.db-wal /data/planner.db-shm' >> "$LOG" 2>&1 || true
CID="$(docker compose ps -a -q planner 2> /dev/null || true)"
if [ -z "$CID" ] || ! docker cp "$BACKUP/planner.db" "$CID:/data/planner.db" >> "$LOG" 2>&1; then
    log "Could not restore the backup automatically. Your copy is in $BACKUP/planner.db"
    exit 1
fi
docker compose up -d >> "$LOG" 2>&1 || true
if wait_healthy; then
    log "Rolled back: running $(app_version) again with RP_TAG=$(env_get RP_TAG). Your data was restored from $BACKUP"
else
    log "Rollback did not start either. Check: cd $DIR && docker compose logs. Backup: $BACKUP"
fi
exit 1
