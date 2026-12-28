# Upgrades

How the app updates, what is automatic, what is manual, and how to cut a release. Everything here
exists in the repository; the last section lists what has only been checked by tests, not on real
hardware.

## One version, one release

- The app version is the number in the `VERSION` file (`x.y.z`). `scripts/bump-app-version.sh X.Y.Z`
  writes it (and its copy `desktop/version.txt`). The Olares chart has its own version and is not
  touched by this script.
- The running app reports it at `GET /api/version` (`{version, build, image_tag?}`). The Docker image
  and the Windows bundle carry `VERSION` as `version.txt`.
- The update check asks the public GitHub Releases of this repository for the latest release (one
  request, no token, 5 s timeout). When the setting is on, it asks once in the background as the
  app starts and again as soon as the setting is switched on, then reuses that answer for 6 hours.
  When it is off, no request is made. If the request fails (offline), the last answer saved in the
  data folder is shown if it is under 6 hours old; a failed check never delays or breaks startup.
  Prereleases are ignored.

## Docker

| Channel | Image tag | Who follows it |
| --- | --- | --- |
| `stable` (default) | moved by hand with the `promote-stable` workflow after a version is checked | family installs |
| `latest` | every build of `main` | Olares, and anyone who runs `update.sh --channel latest` |
| `x.y.z` | pushed when a commit changes `VERSION` | pin a version, and the target of a rollback |

The install kit follows `stable`. The channel is `RP_TAG` in the `.env` file next to `compose.yaml`
(compose reads `${RP_TAG:-stable}`). An `RP_TAG` that is neither `stable` nor `latest` (a pinned
version) is left alone by `update.sh`; `update.sh --channel stable` follows releases again.

**Update by hand:** `sh update.sh [--channel stable|latest]` (Mac/Linux) or
`.\update.ps1 [-Channel stable|latest]` (Windows). It

1. reads the running version from `/api/version`,
2. pulls the new image (nothing is changed if that fails),
3. stops the container and copies `planner.db` out of the volume to `backups/<timestamp>/`;
   **if that copy fails it starts the old container again and stops**; the 3 newest backups are kept,
4. starts the new image and waits up to 90 seconds for `/api/health`,
5. prints and logs `Updated: <old> -> <new>` to `update.log`, or **rolls back** (below).

**Automatic updates:** `install.sh` / `install.ps1` ask "Check for updates automatically each week?
[y/N]". Yes registers a job that runs the update script on Mondays at 10:00: a user crontab line
(Linux), a launchd agent in `~/Library/LaunchAgents` (Mac) or a Task Scheduler task
`RetirementPlannerUpdate` (Windows). The job only runs while the computer is on and Docker is
running; otherwise that week is skipped and logged. `uninstall.sh` / `uninstall.ps1` remove the job
and the container (the data volume stays). Watchtower is deliberately not used: the original is
archived and fails on current Docker, and a scheduled script keeps the pre-update backup under our
control.

**Rollback:** automatic when the new container is not healthy after 90 seconds: the old image is
tagged (`x.y.z` if the old version is known, else `previous`), `RP_TAG` is pinned to it, `planner.db`
is restored from the backup and the old image is started. Look in `update.log`. To roll back by hand
later: `docker compose stop`, copy a backup `planner.db` into the volume, set `RP_TAG=<old x.y.z>` in
`.env`, `docker compose up -d`.

The app also shows a "Version X is available" chip (release notes in the side drawer) when the update
check is on. For Docker (and Olares, which runs the same image) the check is **on by default** too
and runs once at start; switch it off with the footer checkbox
"Check for updates". The drawer shows the exact `update.sh` / `update.ps1`
command; there is no install button for Docker. `RP_UPDATE_CHECK=0` switches the check off for good.

## Windows desktop app

- The update check is **on by default** (footer checkbox "Check for updates", or `RP_UPDATE_CHECK=0`
  to force it off). "Remind me later" hides the chip for 24 hours; "Skip this version" hides that
  version only. Both are kept in the browser's local storage.
- **Update now** (desktop only) asks for confirmation, then: downloads the installer from the release
  (only `RetirementPlanner-Setup-x.y.z.exe` from this repository's release downloads), checks its
  SHA256 against the release's `SHA256SUMS` (a mismatch deletes the file and installs nothing),
  backs up `planner.db` to `data\backups\planner-<version>-<date>.db` with SQLite's backup API (last 3
  kept; a failed backup stops the update), starts the installer silently (`/SILENT /CLOSEAPPLICATIONS
  /RESTARTAPPLICATIONS`), closes the app, and the installer starts the new version.
- **Rollback:** install the older release's installer over it, close the app, and copy the
  `data\backups\planner-<old version>-<date>.db` you want over `planner.db` (the data folder is
  `%LOCALAPPDATA%\RetirementPlanner\data`).
- **Claude Desktop stays connected:** the installer always uses the same folder and
  `RetirementPlanner.exe` name, and `secrets.json` lives in the data folder, so an update keeps the
  connection made with the footer's "Connect to Claude Desktop" button. No reconnect is needed
  unless you moved the program.
- Fallback if anything fails: download `RetirementPlanner-Setup-x.y.z.exe` from the release page and
  run it. SmartScreen may warn once because the installer is not code-signed.

## Mac

The Mac Intel zip (`RetirementPlanner-macOS-Intel-x.y.z.zip`) is **experimental**: unsigned, built on
the `macos-15-intel` runner with the same launcher, and the release does not wait for it. The update
chip shows a link to the release page; there is no silent install (that needs signing). Gatekeeper
needs right-click, Open the first time. Apple-silicon Macs: use Docker (the image is multi-arch), or
the Intel zip under Rosetta. A native Apple-silicon build waits for a usable runner.

## How to cut a release

Every shipped update gets a release, and the Olares chart carries the same number as the app.

1. Pick the number: `scripts/bump-app-version.sh 0.2.0` (the first release, 0.1.0, is already in
   `VERSION`). Commit `VERSION` and `desktop/version.txt`; make sure `make check` is green.
2. Merge to `main`. The `image` workflow publishes `latest`, the git sha tag and, because `VERSION`
   changed, the `0.2.0` tag (amd64 and arm64). Wait for it, then confirm:
   `docker buildx imagetools inspect ghcr.io/coryisakson/retirementplanner:0.2.0`.
3. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`. The `release` workflow checks the tag
   equals `VERSION`, builds the Windows installer (the same `desktop-windows` workflow, self-tested and
   silent-installed on a Windows runner), builds the Mac Intel zip (may fail without blocking),
   writes `SHA256SUMS` for every asset and creates the GitHub Release with generated notes.
4. Open the release page, read the notes, check the assets and `SHA256SUMS`. Install the Windows
   installer once on a test machine if the change touches the launcher or the installer.
5. When the version has been checked, move the family channel: Actions, `promote-stable`, Run
   workflow, version `0.2.0`. Until then `stable` stays on the previous version.
6. Olares is separate: bump the chart as described in docs/DEPLOYMENT.md and upload it.

First release only: the install kit pulls `:stable`, which does not exist until step 5 has been run
once, so promote `0.1.0` before sending the scripts to anyone. The GHCR package must be public.

## What is manual

- Moving `stable` (step 5), tagging, and the Olares chart upload.
- Mac: downloading the zip and opening it past Gatekeeper; no update-in-place.
- Docker: the weekly job only exists if it was chosen at install time; run the script otherwise.
- Windows without the update check: install the newer installer over the old one.

## Not proven without real hardware

Covered by automated tests on Linux: version source, update check parsing and caching, the banner,
checksum verification, backup rotation, installer arguments, the update sequence with fakes, the
Docker scripts run against fake `docker`/`curl`/`crontab`, workflow YAML and file references.

Needs a real run: the Windows one-click update end to end (installer really closes and relaunches the
app; whether SmartScreen prompts for an installer the app downloaded); the PowerShell scripts
(`install.ps1`, `update.ps1`, `uninstall.ps1`, `schtasks`); `docker compose` with a real image,
rollback with a real unhealthy container, and the launchd agent; the `release`, `promote-stable` and
`image` workflows on GitHub (including `gh release create` with `--generate-notes` and `--notes`
together, and the nested-workflow permissions); the Mac Intel bundle opening a window.
