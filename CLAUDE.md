# CLAUDE.md — Retirement & Tax Planner

Self-hosted, single-user web app that projects a household's finances year by year and compares
strategies (401k vs brokerage bridge, Roth conversions, mortgage payoff, Social Security timing,
inheritance) by their lifetime tax, cliff and estate impact. All data is entered by hand. No live feeds.

## Non-negotiables
- **No network calls at runtime.** No telemetry, no CDN assets, no market-data APIs. Everything bundles into the image.
  The one exception is `api/planner_api/updates.py`: a single tokenless request to the public GitHub
  Releases endpoint for the latest version (on by default for the desktop app and Docker, including
  Olares, which runs the Docker image; checked once at start, switchable in the footer, disabled by
  `RP_UPDATE_CHECK=0`). It sends no plan data.
- **Tax law is data, not code.** Brackets, limits, FPL tables, IRMAA tiers, RMD tables, SS bend points live in
  `rules/<year>.yaml`. Code reads them. Never hard-code a dollar threshold in Python.
- **Every rule value carries a `source:` URL and `verified:` date** in the YAML. If you are not sure of a value,
  leave it `null` with a `TODO(verify)` comment. Do not guess tax numbers.
- **The engine is pure.** `engine/` has no I/O, no DB, no FastAPI imports. Inputs in, results out. Deterministic.
- **Every input persists.** Nothing the user types lives only in browser state. Plan inputs are versioned
  (snapshots), so old versions can be reopened and compared.
- **Show the math.** Every computed number in the UI can be expanded to show the formula and the rule values used.

## Stack
- Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 + Alembic, SQLite (file on a mounted volume)
- Frontend: React + TypeScript + Vite, TanStack Query, Recharts. Built in Docker, served as static files by FastAPI.
- One container. `docker compose up` must be the only deploy step. Target host runs Docker Compose (OlaresOS).
- Tests: pytest (+ hypothesis for property tests) for engine; Vitest for frontend; Playwright smoke test optional.
- Lint/format: ruff + mypy --strict on `engine/`; eslint + prettier on `web/`.

## Layout
```
engine/        pure projection + tax engine (package: planner_engine)
  tax/         federal income tax, LTCG/QD stacking, NIIT, FEIE stacking, SS taxability, state (pluggable)
  cliffs/      ACA premium tax credit, Medicaid FPL test, IRMAA (2-year lookback)
  accounts/    account types, withdrawal ordering, RMDs, basis tracking
  strategies/  pluggable policies (withdrawal order, Roth conversion, SS claiming, mortgage payoff)
  locations/   location profiles: local tax by income type, special regimes, treaty credits, asset taxes,
               health cost, living costs, inheritance tax, FX (all user-editable data)
  markets/     return models (fixed, Monte Carlo, historical replay/bootstrap, stress) behind one ReturnPath interface
  withdrawals/ spending strategies (4%, constant %, buckets, guardrails, floor/ceiling, VPW, RMD, essentials)
  recommend/   ranks candidate plans (working years; retirement per location) by user-set weights
  optimize/    search over strategy parameters under constraints
  simulate/    Monte Carlo / replay / stress runner: per-path projections, percentiles, paired runs
rules/         <year>.yaml tax-rule tables + schema
data/historical/  bundled annual returns dataset (JST R6) with SOURCE.md and LICENCE.md
api/           FastAPI app, routes, DB models, migrations
web/           React frontend
tests/         engine golden tests (tests/golden/*.yaml), API tests
docker/        Dockerfile, compose.yaml, entrypoint
```

## Commands
- `make dev` — backend with reload + Vite dev server
- `make test` — pytest + vitest
- `make check` — ruff, mypy, eslint, tests
- `docker compose up --build` — production-like run on http://localhost:8080

## Engine conventions
- Simulation step is one calendar year per person-household. Order within a year: income → required flows
  (RMDs, SS) → spending need → strategy actions (conversions, withdrawals) → tax → cliffs → end balances.
- Tax sources: 401k and IRA balances are tracked as sub-balances (pre-tax, designated Roth, after-tax basis +
  earnings). Contributions split by the account's Roth percentage. Every withdrawal records its source mix and
  the tax rule applied (ordinary, qualified Roth, non-qualified Roth, basis).
- Early access: model 59½, rule of 55 (that employer's plan only), 72(t) SEPP, Roth IRA contribution basis and
  conversion-ladder seasoning explicitly. Never assume penalty-free access; an uncovered early withdrawal gets the
  10% additional tax as its own line.
- Locations: US federal tax is always computed. Local tax, special regimes and treaty credits come from the
  location profile in force that year. Never hard-code a country's rules; seed profiles are data with sources.
- Randomness: every Monte Carlo run takes an explicit seed and stores it with the result. Historical data ships in
  data/ with its source and licence; no downloads at runtime. Spending strategy decides how much; the tax engine
  decides from which accounts.
- Recommendations: only from candidates the engine actually ran; always store the reason, runner-up, score gap
  and input snapshot. Respect account plan-feature checkboxes. Asset-class level only, never named securities.
- RMDs: compute from rules-table ages and divisors per account owner; take the RMD before conversions or other strategy
  withdrawals in a year; Roth accounts have no lifetime RMD; QCDs reduce the taxable RMD and AGI. Golden-test
  every RMD rule against an IRS worked example.
- Money: store and compute in integer cents or `Decimal` for tax math; floats only for growth-rate math, rounded per year.
- Real vs nominal: inputs and outputs are nominal; the UI can show real (inflation-adjusted) values. Rule tables
  for future years are inflation-indexed from the last verified year using the user's inflation assumption, and
  results are marked "projected rule".
- Every result row includes a `trace` (which rules fired, which thresholds were near) for the "show the math" UI.

## Tests
- Every tax function needs golden tests against a worked example with a cited source (IRS publication, form
  instructions, or a hand calculation written out in the test file).
- Cliff functions need boundary tests at threshold − $1, threshold, threshold + $1.
- A change to `rules/*.yaml` must not change any golden test result unless the test is updated in the same commit
  with the reason.

## Don'ts
- Don't add auth providers, cloud storage, or multi-user features.
- Don't add a dependency that phones home.
- Don't present output as tax advice; the UI footer says results are estimates to check with a tax professional.
