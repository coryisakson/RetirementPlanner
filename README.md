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
