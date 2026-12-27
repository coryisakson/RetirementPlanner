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
    image: ghcr.io/coryisakson/retirementplanner:${RP_TAG:-stable}
    environment:
      RP_IMAGE_TAG: ${RP_TAG:-stable}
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

# The channel the update script follows: stable (verified releases) or latest (every build).
[ -f "$DIR/.env" ] || printf 'RP_TAG=stable\n' > "$DIR/.env"

# Keep the update and uninstall scripts next to the compose file (scheduled updates run from here).
HERE="$(cd "$(dirname "$0")" && pwd)"
for f in update.sh uninstall.sh UNINSTALL.md update.command; do
    if [ -f "$HERE/$f" ] && [ "$HERE/$f" != "$DIR/$f" ]; then
        cp "$HERE/$f" "$DIR/$f"
    fi
done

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

# Weekly automatic updates (opt-in). RP_AUTO_UPDATE=y|n answers without asking.
MARK="# retirement-planner-update"
PLIST="$HOME/Library/LaunchAgents/com.retirementplanner.update.plist"
ANSWER="${RP_AUTO_UPDATE:-}"
if [ -z "$ANSWER" ]; then
    printf 'Check for updates automatically each week? [y/N] '
    if (: < /dev/tty) 2> /dev/null; then
        read -r ANSWER < /dev/tty || ANSWER=""
    else
        read -r ANSWER || ANSWER=""
    fi
fi
case "$ANSWER" in
    [yY] | [yY][eE][sS])
        if [ ! -f "$DIR/update.sh" ]; then
            echo "update.sh was not next to install.sh, so no weekly job was set up. Download update.sh into $DIR and run install.sh again."
        elif [ "$(uname -s)" = "Darwin" ]; then
            mkdir -p "$HOME/Library/LaunchAgents"
            cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.retirementplanner.update</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>$DIR/update.sh</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
</dict>
</plist>
PLISTEOF
            launchctl bootout "gui/$(id -u)" "$PLIST" > /dev/null 2>&1 || true
            launchctl bootstrap "gui/$(id -u)" "$PLIST" > /dev/null 2>&1 || launchctl load "$PLIST" > /dev/null 2>&1 || true
            echo "Weekly update check registered (Mondays 10:00, launchd). Log: $DIR/update.log"
        elif command -v crontab > /dev/null 2>&1; then
            { crontab -l 2> /dev/null | grep -v "$MARK" || true; echo "0 10 * * 1 /bin/sh $DIR/update.sh $MARK"; } | crontab -
            echo "Weekly update check registered (Mondays 10:00, crontab). Log: $DIR/update.log"
        else
            echo "crontab was not found, so no weekly job was set up. Run update.sh yourself now and then."
        fi
        ;;
    *) echo "No automatic updates. Run update.sh whenever you want to update." ;;
esac

cat <<MSG

Stop:    cd $DIR && docker compose stop
Start:   cd $DIR && docker compose start
Update:  run update.sh (it backs up your data first; --channel latest follows every build)
Your data lives in the Docker volume 'planner-data'.
MSG
