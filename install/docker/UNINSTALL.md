# Uninstall (Docker kit)

Easiest: run `sh uninstall.sh` (Mac / Linux) or `.\uninstall.ps1` (Windows) from the install folder.
It removes the weekly update job if you chose one, and stops and removes the container; your data
stays in the `planner-data` volume.

By hand, from the install folder (`~/RetirementPlanner` or `%USERPROFILE%\RetirementPlanner`):

- Stop the app, keep your data: `docker compose down`
- Remove the app **and your data** (the `planner-data` volume): `docker compose down -v`
  — copy `planner.db` out first (see `backups/` from `update.sh` / `update.ps1`).
- Remove the downloaded image: `docker image rm ghcr.io/coryisakson/retirementplanner`
- Then delete the install folder.
