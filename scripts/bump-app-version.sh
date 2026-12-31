#!/bin/sh
# Set the app version (desktop + Docker image): scripts/bump-app-version.sh X.Y.Z
# VERSION is the single source. The deploy chart has its own version number and is not touched here.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NEW="${1:-}"

if ! printf '%s' "$NEW" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "usage: $0 X.Y.Z (three numbers, no leading v or suffix)" >&2
    exit 2
fi

printf '%s\n' "$NEW" > "$ROOT/VERSION"
sed -i.bak "s/^RELEASE_DATE = .*/RELEASE_DATE = \"$(date -u +%F)\"/" "$ROOT/api/planner_api/version.py"
rm -f "$ROOT/api/planner_api/version.py.bak"
echo "App version is now $NEW. Commit VERSION, then tag v$NEW."
