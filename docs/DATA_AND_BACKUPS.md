# Your data: location, backup, upgrades

Where plans are stored, how to back them up and what happens on upgrade. Back to the [README](../README.md).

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
