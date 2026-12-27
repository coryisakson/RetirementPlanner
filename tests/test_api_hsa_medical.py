"""API: `hsa_medical_while_working` (schema 20) is validated, stored, returned and projected.

Synthetic scenarios only."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection_cache import cache_key
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.projection import Scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _scenario(cap: str | None = None, medical: str = "6000.00") -> dict[str, Any]:
    s = copy.deepcopy(sample_scenario())
    s["end_year"] = 2028
    s["spending"]["medical_annual"] = medical
    contributions: dict[str, Any] = {"amount": "1000.00", "indexed": False}
    if cap is not None:
        contributions["hsa_medical_while_working"] = cap
    s["accounts"].append(
        {
            "account": {"kind": "hsa", "id": "hsa", "owner": "taxpayer", "balance": "20000.00"},
            "asset_mix": {"bonds": "1"},
            "contributions": contributions,
        }
    )
    return s


def _hsa_medical(rows: list[dict[str, Any]], year: int) -> str:
    row = next(r for r in rows if r["year"] == year)
    (w,) = [w for w in row["withdrawals"] if w["account_id"] == "hsa" and w["purpose"] == "medical"]
    return w["amount"]


def test_schema_version_is_27() -> None:
    # 27: health inflation (26: health costs by phase, 25: extra contributions)
    assert SCHEMA_VERSION == 27


def test_field_round_trips_through_save_open_and_run(client: TestClient) -> None:
    r = client.post("/api/plans", json={"name": "Hsa cap", "scenario": _scenario("2000.00")})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    v = client.get(f"/api/plans/{pid}/versions/1").json()
    assert v["schema_version"] == SCHEMA_VERSION
    hsa = next(a for a in v["scenario"]["accounts"] if a["account"]["id"] == "hsa")
    assert hsa["contributions"]["hsa_medical_while_working"] == "2000.00"
    run = client.post("/api/projection/run", json=v["scenario"])
    assert run.status_code == 200, run.text
    assert _hsa_medical(run.json()["rows"], 2026) == "2000.00"
    uncapped = client.post("/api/projection/run", json=_scenario()).json()
    assert _hsa_medical(uncapped["rows"], 2026) == "6000.00"


def test_validation_errors_are_422_with_the_field_path(client: TestClient) -> None:
    r = client.post("/api/projection/run", json=_scenario("6000.01"))
    assert r.status_code == 422
    msgs = " ".join(e["msg"] for e in r.json()["detail"])
    assert "cannot exceed the household's medical expenses" in msgs
    assert "hsa_medical_while_working" in msgs

    r = client.post("/api/projection/run", json=_scenario("1.00", medical="0.00"))
    assert r.status_code == 422

    r = client.post("/api/projection/run", json=_scenario("-1.00"))
    assert r.status_code == 422
    assert "hsa_medical_while_working" in str(r.json()["detail"][0]["loc"])

    s = _scenario("100.00")
    s["accounts"][0]["contributions"]["hsa_medical_while_working"] = "100.00"  # a 401(k)
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    msg = " ".join(e["msg"] for e in r.json()["detail"])
    assert "accounts[0].contributions.hsa_medical_while_working" in msg


def test_cache_key_differs_when_the_field_differs() -> None:
    def key(cap: str | None) -> str:
        return cache_key(Scenario.model_validate(_scenario(cap)), "r")

    assert key(None) != key("0.00") != key("2000.00")
    assert key("2000.00") == key("2000.00")


def test_old_stored_scenario_opens_and_runs_unchanged(client: TestClient) -> None:
    v19 = _scenario()
    v19["accounts"][-1]["contributions"].pop("hsa_medical_while_working", None)
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Pre-20"},
        "versions": [
            {
                "number": 1,
                "schema_version": 19,
                "created_at": "2026-12-01T00:00:00Z",
                "scenario": v19,
            }
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    stored = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    hsa = next(a for a in stored["scenario"]["accounts"] if a["account"]["id"] == "hsa")
    assert hsa["contributions"]["hsa_medical_while_working"] is None
    assert Scenario.model_validate(upgrade_scenario(v19, 19, target=20)) == Scenario.model_validate(
        stored["scenario"]
    )
    before = client.post("/api/projection/run", json=v19).json()
    after = client.post("/api/projection/run", json=stored["scenario"]).json()
    assert before["rows"] == after["rows"]
    assert _hsa_medical(after["rows"], 2026) == "6000.00"  # as before: the HSA pays all medical


def test_v26_json_upgrades_to_27_with_assumptions_untouched() -> None:
    old = copy.deepcopy(sample_scenario())
    assumptions = copy.deepcopy(old["assumptions"])
    assert "health_inflation" not in assumptions
    up = upgrade_scenario(old, 26)
    assert up["assumptions"] == assumptions
    assert Scenario.model_validate(up).assumptions.health_inflation is None
