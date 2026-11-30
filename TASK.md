# Task: BRIEF.md section 12, step 7 (Persistence)
Read BRIEF.md and CLAUDE.md ("Every input persists", snapshots/versioning, SQLite on a mounted volume, SQLAlchemy 2 + Alembic, JSON export/import). Existing: engine, /api/projection/run + /sample, Projection page with an in-browser scenario form.
## Build
1. DB: SQLAlchemy 2 models + Alembic migrations (initial migration committed, runs automatically at container start via entrypoint, idempotent). SQLite file at `$DATA_DIR/planner.db` (default /data; the Olares chart mounts appData there, runs as uid 1000). WAL mode, foreign keys on. Store money as integer cents or decimal strings, never float.
2. Model: `Plan` (name, notes, created/updated, archived flag) and immutable `PlanVersion` snapshots (plan_id, version number, scenario JSON validated against the existing Pydantic scenario model, schema_version, note, created_at). Saving the plan always creates a new version; old versions can be reopened, restored (creates a new version copying the old), renamed/noted, and compared (a diff endpoint returning field-level changes between two versions, and optionally the headline results of both runs: lifetime tax, ending balances, first shortfall year). Optionally cache run results keyed by version id + engine version + rules hash.
3. API: CRUD for plans and versions, `POST /api/plans/{id}/versions`, `GET /api/plans/{id}/versions/{n}`, `POST .../restore`, `GET /api/plans/{id}/diff?a=&b=`, `POST /api/plans/{id}/versions/{n}/run`, JSON export (whole plan with all versions, or single version) and import (validate, never overwrite; creates a new plan; reject unknown schema_version with a clear error). Schema-version migration hook for scenario JSON (stub with one test).
4. UI: Plans list page (create, rename, archive, delete with confirm), the Projection page loads/saves a plan (Save = new version with optional note, shows version history list, open old version, restore, compare two versions side by side with the diff and headline results), Export/Import buttons. Autosave a draft locally is NOT enough: nothing lives only in browser state. Keep sample scenario as "New plan from sample".
5. Docs: README section on data location, backup (copy the DB / use export), upgrade behaviour (migrations on start; never drop data).
## Tests
- DB/API tests with a temp SQLite: create/save/version/restore/diff/export/import round trip equals original; migration from empty DB; concurrent-safe version numbering; import of bad JSON rejected; app restart (new engine on same file) retains data.
- Vitest for the plans list, save, history, compare.
- Alembic: `alembic upgrade head` on empty file works; add a test that models match migrations (no autogenerate drift).
- Prove end to end locally: run uvicorn with DATA_DIR=temp, create plan via curl, save two versions, diff them, export, restart the server, confirm data persists. Report the output.
- `make check` passes; existing tests unchanged unless justified.
## Constraints
No auth providers, no cloud, no multi-user. No new dependency that phones home. Don't touch the Olares chart (Hermes will verify the volume path) or workflows, but make the DB path configurable by DATA_DIR and verify the Dockerfile creates/uses /data writable by uid 1000; fix the Dockerfile only if needed and say so.
Report: what is covered, judgment calls, gaps.
