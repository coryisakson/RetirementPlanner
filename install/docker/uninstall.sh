#!/bin/sh
# Retirement & Tax Planner: uninstall the Docker install (macOS / Linux).
# Removes the weekly update job and stops and removes the container. Your data (the Docker volume
# planner-data) and the backups folder are kept; see UNINSTALL.md to delete them.
set -eu

DIR="${HOME}/RetirementPlanner"
MARK="# retirement-planner-update"
PLIST="$HOME/Library/LaunchAgents/com.retirementplanner.update.plist"

# Weekly update job (launchd on macOS, crontab on Linux).
if [ -f "$PLIST" ]; then
    launchctl bootout "gui/$(id -u)" "$PLIST" > /dev/null 2>&1 || launchctl unload "$PLIST" > /dev/null 2>&1 || true
    rm -f "$PLIST"
    echo "Removed the weekly update job (launchd)."
fi
if command -v crontab > /dev/null 2>&1 && crontab -l 2> /dev/null | grep -q "$MARK"; then
    crontab -l 2> /dev/null | grep -v "$MARK" | crontab -
    echo "Removed the weekly update job (crontab)."
fi

if [ -f "$DIR/compose.yaml" ] && command -v docker > /dev/null 2>&1; then
    (cd "$DIR" && docker compose down)
    echo "Stopped and removed the app container. Your data volume 'planner-data' is still there."
fi
echo "To delete your data and the install folder too, follow $DIR/UNINSTALL.md (copy planner.db out first)."
