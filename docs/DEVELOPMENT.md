# Development

Building, testing and the repository layout. Back to the [README](../README.md).

Requires Python 3.12+ and Node 22+.

```sh
make install     # .venv with the Python package + dev tools, and web/node_modules
make dev         # FastAPI with reload on :8000 + Vite on :5173 (proxies /api)
make check       # ruff, mypy --strict on engine/, eslint + prettier, pytest, vitest
make run         # build the React shell and serve it from FastAPI on http://127.0.0.1:8080
```

Layout: `engine/` (pure engine, package `planner_engine`), `api/` (FastAPI, package `planner_api`),
`web/` (React + TypeScript + Vite), `rules/` (tax-rule YAML), `tests/`, `docker/`, `olares/`.

The app makes no network calls at runtime apart from the update check (`api/planner_api/updates.py`,
on by default for the desktop app and Docker, off with `RP_UPDATE_CHECK=0`): the frontend is bundled,
and every response carries a same-origin-only Content-Security-Policy.

## Number boxes

Every numeric field uses `web/src/NumberInput.tsx` (a test fails on any other `type="number"`).
The box keeps what is typed while focused, so it can be empty or part-way ("6" on the way to
"65"); it never writes 0 for a blank. Complete numbers go to `onValue` as they are typed, and a
number below `min` that could still grow into range is held back until it is complete. A
nullable box (`nullable`) commits `null` when emptied. A required box left blank is an error:
it stays empty, shows "<field> is required", is listed in the issues, and blocks Save, Save as
new plan, the wizard's Next/Skip/Create and the Run buttons (`numberErrors.ts` holds the shared
list; `BlockedNote` and `StaleResultsNote` show it). Out-of-range text is an inline error on blur
(`clamp` moves it to the limit instead; `strict` also keeps it out of the model). Blur drops
leading zeros ("007" becomes "7"); a typed 0 stays 0.
