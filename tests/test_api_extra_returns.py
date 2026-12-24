"""API: dated extra contributions and a fixed return per account (schema 25): the additive
migration leaves saved plans byte-identical, and a plan using both saves, reopens and runs."""

from __future__ import annotations

import copy
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import upgrade_scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def test_migration_from_24_leaves_existing_plans_byte_identical() -> None:
    old = copy.deepcopy(sample_scenario())
    before = json.dumps(old, sort_keys=True)
    assert json.dumps(upgrade_scenario(old, 24), sort_keys=True) == before


def _with_both() -> dict[str, Any]:
    s = copy.deepcopy(sample_scenario())
    k = s["accounts"][0]
    k["account"]["features"] = {"allows_after_tax": True}
    k["contributions"]["extra"] = [{"start_year": 2027, "end_year": 2028, "after_tax": "100.00"}]
    s["accounts"][3]["return_override"] = "0.05"
    return s


def test_a_plan_with_both_saves_reopens_and_runs(client: TestClient) -> None:
    r = client.post("/api/plans", json={"name": "Both", "scenario": _with_both()})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["schema_version"] == 25
    extra = stored["scenario"]["accounts"][0]["contributions"]["extra"]
    assert extra[0]["after_tax"] == "100.00" and extra[0]["indexed"] is False
    assert stored["scenario"]["accounts"][3]["return_override"] == "0.05"
    run = client.post(f"/api/plans/{pid}/versions/1/run")
    assert run.status_code == 200, run.text
    plain = client.post("/api/projection/run", json=sample_scenario()).json()
    assert run.json()["summary"] != plain["summary"]


def test_bad_values_carry_field_paths(client: TestClient) -> None:
    s = _with_both()
    s["accounts"][0]["contributions"]["extra"] = [
        {"start_year": 2029, "end_year": 2027, "amount": "1"}
    ]
    s["accounts"][3]["return_override"] = "0.9"
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    locs = {".".join(str(p) for p in e["loc"]) for e in r.json()["detail"]}
    assert any(loc.endswith("contributions.extra.0") for loc in locs)
    assert any(loc.endswith("accounts.3.return_override") for loc in locs)
