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
	$(PY) -m pytest

test-web:
	cd web && $(NPM) test

lint: lint-py lint-web

lint-py:
	$(PY) -m ruff check .
	$(PY) -m ruff format --check .

typecheck:
	$(PY) -m mypy

lint-web:
	cd web && $(NPM) run lint

check: lint typecheck test

format:
	$(PY) -m ruff format .
	$(PY) -m ruff check --fix .
	cd web && $(NPM) run format

# Production-like local run of the built shell on :8080.
run: build
	DATA_DIR=./data $(PY) -m uvicorn planner_api.main:app --host 127.0.0.1 --port 8080

clean:
	rm -rf web/dist .pytest_cache .mypy_cache .ruff_cache
