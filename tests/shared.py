"""Constants and helpers several test modules would otherwise each redefine (not collected)."""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI
from fastapi.testclient import TestClient

from planner_engine.locations import load_location_dir
from planner_engine.projection import Assumptions
from planner_engine.projection.models import CoveragePeriod, HealthPlan
from planner_engine.rules import TaxRules, load_rules_file
from planner_engine.rules.loader import parse_rules

D = Decimal
_ROOT = Path(__file__).resolve().parents[1]

RULES = [load_rules_file(_ROOT / "rules" / "2026.yaml")]
SEEDS = {p.id: p for p in load_location_dir(_ROOT / "rules" / "locations")}

_ZERO = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
ZERO_RETURNS = Assumptions(inflation=D("0.025"), returns=_ZERO)  # flat returns, 2.5% inflation
ZERO_GROWTH = Assumptions(inflation=D(0), returns=_ZERO)  # flat returns, no inflation
ACA_2026 = HealthPlan(
    coverage=(
        CoveragePeriod(
            person="taxpayer", kind="aca", start_year=2026, end_year=2026, slcsp_annual=D(8000)
        ),
    )
)


def make_plan(client: TestClient, scenario: dict[str, Any], name: str = "Small") -> int:
    r = client.post("/api/plans", json={"name": name, "scenario": scenario})
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


@contextmanager
def live_server(app: FastAPI) -> Iterator[int]:
    """Serve `app` on a free localhost port for the duration of the block; yields the port."""
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 20
    while not server.started and time.time() < deadline:
        time.sleep(0.02)
    assert server.started
    try:
        yield int(server.servers[0].sockets[0].getsockname()[1])
    finally:
        server.should_exit = True
        thread.join(20)


def with_null(raw: dict[str, Any], *path: str) -> TaxRules:
    """Parse `raw` with the rule at `path` replaced by a null placeholder."""
    node = raw
    for key in path:
        node = node[key]
    node.clear()
    node.update({"value": None, "todo": "TODO(verify) test placeholder"})
    return parse_rules(raw)
