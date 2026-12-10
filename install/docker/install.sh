#!/bin/sh
# Retirement & Tax Planner: one-command Docker install (macOS / Linux).
# Creates ~/RetirementPlanner, writes compose.yaml, pulls the image and starts the app.
set -eu

DIR="${HOME}/RetirementPlanner"
URL="http://127.0.0.1:8080"

if ! command -v docker >/dev/null 2>&1; then
    echo "Docker is not installed. Install Docker Desktop (search for 'Docker Desktop' on docker.com), start it, then run this script again." >&2
    exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
    echo "Docker is installed but 'docker compose' is missing. Update Docker Desktop to a current version and run this script again." >&2
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    echo "Docker is installed but not running. Start Docker Desktop, wait until it says it is running, then run this script again." >&2
    exit 1
fi

mkdir -p "$DIR"
cat > "$DIR/compose.yaml" <<'EOF'
services:
  planner:
    image: ghcr.io/coryisakson/retirementplanner:${RP_TAG:-latest}
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - planner-data:/data
    restart: unless-stopped
    healthcheck:
      test:
        - CMD
        - python
        - -c
        - "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=4)"
      interval: 30s
      timeout: 5s
      start_period: 10s
      retries: 3

volumes:
  planner-data:
EOF

cd "$DIR"
docker compose pull
docker compose up -d

echo "Waiting for the app to start..."
i=0
until curl -fsS "$URL/api/health" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -gt 60 ]; then
        echo "The app did not answer after 2 minutes. Check: cd $DIR && docker compose logs" >&2
        exit 1
    fi
    sleep 2
done

echo "Retirement & Tax Planner is running at $URL"
if command -v open >/dev/null 2>&1; then
    open "$URL" || true
elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
fi

cat <<MSG

Stop:    cd $DIR && docker compose stop
Start:   cd $DIR && docker compose start
Update:  run update.sh (it backs up your data first)
Your data lives in the Docker volume 'planner-data'.
MSG
