# Uninstall (Docker kit)

From the install folder (`~/RetirementPlanner` or `%USERPROFILE%\RetirementPlanner`):

- Stop the app, keep your data: `docker compose down`
- Remove the app **and your data** (the `planner-data` volume): `docker compose down -v`
  — copy `planner.db` out first (see `backups/` from `update.sh` / `update.ps1`).
- Remove the downloaded image: `docker image rm ghcr.io/coryisakson/retirementplanner`
- Then delete the install folder.
