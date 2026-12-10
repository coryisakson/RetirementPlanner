# Automating upgrades (planned, not built)

Nothing on this page exists yet. Today, updating is manual: run `update.sh` / `update.ps1` (Docker)
or install the newer Windows installer over the old one. See the README "Install" section.

## Docker
1. **Now:** the update script (back up `planner.db`, `docker compose pull && up -d`). Data lives in a
   named volume; schema migrations run at start.
2. **Automatic, planned:** do not use containrrr Watchtower (archived, fails on Docker 29). Preferred:
   a scheduled task that runs the update script weekly (Task Scheduler / cron / launchd), offered as an
   opt-in question by the install script, so the pre-upgrade backup stays under our control. Alternative:
   the maintained fork nicholas-fedor/watchtower as an extra compose service.
3. **Version tags, planned:** the image has `latest` and git-sha tags only. Add `x.y.z` tags and a
   `stable` tag moved after verification. Rollback = pin the previous tag and restore the backup.

## Windows
1. In-app update check on start (and weekly) against the GitHub Releases "latest" of the public repo
   (no token); banner "Version X is available" with release notes.
2. One-click update: download the installer to a temp folder, verify its SHA256 from the release, back up
   `planner.db`, close the app, run the Inno installer with `/SILENT /CLOSEAPPLICATIONS`, relaunch.
   Whether SmartScreen prompts for app-downloaded installers is unverified.
3. Alternatives considered: Velopack/Squirrel (delta updates, repackaging), winget (needs a public
   manifest). Recommended: in-app check + silent installer.

## Mac (when built)
Intel bundle with an unsigned zip/DMG; banner with a download link only (no silent install without
signing). Apple-silicon native build once a runner is available; the Docker route works today.

## One release pipeline
A `v*` tag builds the multi-arch image with version tags, the Windows installer, a Mac zip and
SHA256SUMS, then publishes a GitHub Release. The app would expose its version at `/api/version`.

## Risks
Unsigned apps trigger one-time SmartScreen/Gatekeeper warnings. A silent installer must cope with a
running app and a locked database. Rollback needs the pre-upgrade backups (last 3 are kept).
