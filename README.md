# Retirement & Tax Planner

Self-hosted, single-user web app that projects a household's finances year by year and compares
strategies by their lifetime tax, cliff and estate impact. See [BRIEF.md](BRIEF.md) for the full brief
and [CLAUDE.md](CLAUDE.md) for the engineering rules.

*Results are estimates for planning, not tax advice. Check decisions with a tax professional.*

## Install on Olares (primary)

The app ships as one image, `ghcr.io/coryisakson/retirementplanner` (linux/amd64), and an Olares
chart in [`olares/retirementplanner/`](olares/retirementplanner/).

1. **Image.** Pushing to `main` (or running the `image` workflow by hand) builds
   `docker/Dockerfile` and pushes the tags `latest` and `<git sha>` to GHCR using the built-in
   `GITHUB_TOKEN`. Olares only pulls public images, so after the first push set the GHCR package
   visibility to **public** (GitHub → Packages → retirementplanner → Package settings).
2. **Chart.** Lint and package (bump `version` in `Chart.yaml` *and* `metadata.version` in
   `OlaresManifest.yaml` together on every re-upload):
   ```sh
   olares-cli chart lint olares/retirementplanner
   olares-cli chart package olares/retirementplanner -o olares   # -> olares/retirementplanner-<version>.tgz
   ```
3. **Upload and install** on your Olares:
   ```sh
   olares-cli market upload olares/retirementplanner-<version>.tgz
   olares-cli market install retirementplanner -s upload --version <version> --watch
   ```
   The install screen asks for `APP_PASSWORD_HASH`, the argon2 hash of your login password
   (e.g. `python -c "from argon2 import PasswordHasher; print(PasswordHasher().hash('…'))"`).
   It is stored in a Kubernetes Secret, never in the chart.

What the chart sets up: one Deployment running as uid 1000, `/data` (SQLite and backups) on the
app's Olares **Data** area (`.Values.userspace.appData`), one private entrance on port 8080, and
`apiTimeout: 0` so long Monte Carlo runs are not cut off by the entrance proxy.

To pin a build instead of following `latest`, set `image.tag` in `olares/retirementplanner/values.yaml`
to a git sha.

## Run locally with Docker Compose

```sh
docker compose up --build        # http://localhost:8080
```

`compose.yaml` (repo root) builds `docker/Dockerfile`: multi-stage, non-root (uid 1000), one `/data`
volume, port 8080, with a healthcheck on `/api/health`.

## Your data: location, backup, upgrades

**Where it lives.** Everything you enter is stored in one SQLite file, `$DATA_DIR/planner.db`
(`DATA_DIR` defaults to `/data`, the container volume; `make dev` and `make run` use `./data`).
On Olares that is the app's **Data** area; with Docker Compose it is the `planner-data` volume.
SQLite runs in WAL mode, so you may also see `planner.db-wal` and `planner.db-shm` next to it.
Money is stored as exact decimal strings, never as floating point.

**Plans and versions.** Every *Save version* writes a new, immutable snapshot of the plan's inputs
(with an optional note); old versions can be opened, compared, exported or restored (restore makes
a new version, it never rewrites history). Edits you have not saved yet are kept on the server as
the plan's draft, so closing the browser does not lose them.

**Backup.** Either:
- *Export* in the UI (a whole plan with all versions, or a single version) gives a JSON file that
  *Import* reads back as a **new** plan (import never overwrites an existing one, and rejects files
  from a newer, unknown format or scenario schema version with a clear message); or
- copy the database while the app is stopped (`docker compose stop`, copy `planner.db` from the
  volume, start again). With the app running, use SQLite's online backup instead of a plain copy:
  `sqlite3 /data/planner.db ".backup /data/planner-backup.db"`.

**Upgrades.** On every start the container runs the Alembic migrations
(`python -m planner_api.db.migrate`, then the app checks again on startup) to bring the database to
the current schema. Migrations are idempotent, only ever add or reshape, and never drop your data.
Saved scenario JSON carries a `schema_version`; older versions are upgraded when read, while the
stored rows stay exactly as saved. Take an export or a DB copy before a major upgrade anyway.

## Development

Requires Python 3.12+ and Node 22+.

```sh
make install     # .venv with the Python package + dev tools, and web/node_modules
make dev         # FastAPI with reload on :8000 + Vite on :5173 (proxies /api)
make check       # ruff, mypy --strict on engine/, eslint + prettier, pytest, vitest
make run         # build the React shell and serve it from FastAPI on http://127.0.0.1:8080
```

Layout: `engine/` (pure engine, package `planner_engine`), `api/` (FastAPI, package `planner_api`),
`web/` (React + TypeScript + Vite), `rules/` (tax-rule YAML), `tests/`, `docker/`, `olares/`.

The app makes no network calls at runtime: the frontend is bundled, and every response carries a
same-origin-only Content-Security-Policy.
