PYTHON ?= python3
VENV   ?= .venv
PY     := $(VENV)/bin/python
NPM    ?= npm

.PHONY: install install-py install-web dev dev-api dev-web build test test-py test-web \
        lint lint-py lint-web typecheck check format run clean

install: install-py install-web

$(PY):
	$(PYTHON) -m venv $(VENV)

install-py: $(PY)
	$(PY) -m pip install -e '.[dev]'

install-web:
	cd web && $(NPM) install

# Backend with reload on :8000 + Vite dev server on :5173 (proxies /api to the backend).
dev:
	$(MAKE) -j2 dev-api dev-web

dev-api:
	DATA_DIR=./data $(PY) -m uvicorn planner_api.main:app --reload --port 8000

dev-web:
	cd web && $(NPM) run dev

build:
	cd web && $(NPM) run build

test: test-py test-web

test-py:
	$(PY) -m pytest -n auto

test-web:
	cd web && $(NPM) test

lint: lint-py lint-web

lint-py:
	$(PY) -m ruff check .
	$(PY) -m ruff format --check .

typecheck:
	$(PY) -m mypy
	cd web && npx tsc -b

lint-web:
	cd web && $(NPM) run lint

check: lint typecheck test

format:
	$(PY) -m ruff format .
	$(PY) -m ruff check --fix .
	cd web && $(NPM) run format

# Production-like local run of the built shell on :8080 (override: make run DATA_DIR=... PORT=...).
DATA_DIR ?= ./data
PORT     ?= 8080
run: build
	DATA_DIR=$(DATA_DIR) $(PY) -m uvicorn planner_api.main:app --host 127.0.0.1 --port $(PORT)

# Persistence check against a server started with `make run DATA_DIR=<tmp> PORT=8765`:
# E2E=create before restarting it, E2E=check after restarting on the same DATA_DIR.
E2E ?= create
e2e-persistence:
	$(PY) tests/e2e_persistence.py http://127.0.0.1:$(PORT) $(E2E)

# Strategy check against the same server: each strategy on the sample, RMD threshold, levers.
e2e-strategies:
	$(PY) tests/e2e_strategies.py http://127.0.0.1:$(PORT)

# Location timelines against the same server: McCall vs Sulmona vs Stuttgart on the sample.
e2e-locations:
	$(PY) tests/e2e_locations.py http://127.0.0.1:$(PORT)

# Optimizer against the same server: IRMAA tier 1 on the sample, apply, compare (W = weight).
W ?= 0
e2e-optimizer:
	$(PY) tests/e2e_optimizer.py http://127.0.0.1:$(PORT) $(W)

# Recommendations against the same server: sample plan (or SCENARIO=<file.json>), balanced then
# "Safety first" weights.
RPATHS ?= 100
SCENARIO ?=
e2e-recommend:
	$(PY) tests/e2e_recommend.py http://127.0.0.1:$(PORT) $(RPATHS) $(SCENARIO)

# FEIE checkboxes against the same server: the sample in Stuttgart with wages and retired.
e2e-feie:
	$(PY) tests/e2e_feie.py http://127.0.0.1:$(PORT)

clean:
	rm -rf web/dist .pytest_cache .mypy_cache .ruff_cache
