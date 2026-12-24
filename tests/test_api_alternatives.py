"""API: alternative holdings (schema 24): presets endpoint, additive migration, validation errors
with field paths, save/open/run. SYNTHETIC scenarios only."""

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
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.accounts import ALT_PRESETS


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _scenario(**alt: Any) -> dict[str, Any]:
    s = copy.deepcopy(sample_scenario())
    s["end_year"] = 2030
    account = {
        "kind": "alternative",
        "id": "gold",
        "name": "Gold coins",
        "owner": "taxpayer",
        "preset": "gold",
        "balance": "50000.00",
        "cost_basis": "30000.00",
        **alt,
    }
    s["accounts"].append({"account": account})
    return s


def test_schema_version_is_25() -> None:
    assert SCHEMA_VERSION == 25  # 25: extra contributions and a fixed return per account


def test_presets_endpoint_serves_the_engine_table(client: TestClient) -> None:
    body = client.get("/api/alt-presets").json()
    assert set(body["presets"]) == set(ALT_PRESETS)
    gold = body["presets"]["gold"]
    assert gold["tax_class"] == "collectible"
    assert gold["costs"]["physical"]["sale_cost"] == "0.03"
    assert gold["costs"]["etf"]["sale_cost"] == "0.002"
    assert body["presets"]["crypto"]["tax_class"] == "property"
    assert body["tax_classes"]["collectible"] == "collectible (28% cap)"
    assert "assumption" in body["disclaimer"]


def test_migration_leaves_existing_plans_byte_identical() -> None:
    old = copy.deepcopy(sample_scenario())
    before = json.dumps(old, sort_keys=True)
    assert json.dumps(upgrade_scenario(old, 23), sort_keys=True) == before


def test_round_trip_save_open_and_run(client: TestClient) -> None:
    r = client.post("/api/plans", json={"name": "Alt", "scenario": _scenario()})
    assert r.status_code == 201, r.text
    v = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()
    assert v["schema_version"] == SCHEMA_VERSION
    gold = next(a for a in v["scenario"]["accounts"] if a["account"]["id"] == "gold")["account"]
    assert gold["holding_cost"] == "0.006"  # the preset default is stored on the holding
    run = client.post("/api/projection/run", json=v["scenario"])
    assert run.status_code == 200, run.text
    assert "alternatives" in run.json()["rows"][0]


def test_validation_errors_carry_field_paths(client: TestClient) -> None:
    bad = _scenario(balance="-5", preset="gold")
    r = client.post("/api/projection/run", json=bad)
    assert r.status_code == 422
    locs = [".".join(str(x) for x in e["loc"]) for e in r.json()["detail"]]
    assert any(loc.endswith("account.alternative.balance") for loc in locs), locs

    unknown = client.post("/api/projection/run", json=_scenario(preset="platinum_bars"))
    assert unknown.status_code == 422
    assert "preset" in json.dumps(unknown.json())


def test_asset_mix_and_contributions_are_rejected_on_a_holding(client: TestClient) -> None:
    s = _scenario()
    s["accounts"][-1]["contributions"] = {"amount": "100.00"}
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    assert "no contributions" in r.text
