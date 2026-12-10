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

The app makes no network calls at runtime: the frontend is bundled, and every response carries a
same-origin-only Content-Security-Policy.
