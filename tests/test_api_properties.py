"""API: scenario `properties` (schema 13) are validated, stored, returned and projected.

Synthetic scenarios only."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import DEFAULT_RULES_DIR
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION
from planner_engine.locations import load_location_dir

SEEDS = {p.id: p for p in load_location_dir(DEFAULT_RULES_DIR / "locations")}


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _scenario(**prop: Any) -> dict[str, Any]:
    s = copy.deepcopy(sample_scenario())
    s["locations"] = [SEEDS["us-id-mccall"].model_dump(mode="json")]
    s["end_year"] = 2030
    s["properties"] = [
        {
            "id": "lot",
            "label": "Synthetic lot",
            "location_id": "us-id-mccall",
            "value": "400000.00",
            "growth": "0",
            "sold_year": None,
            "rented": False,
            **prop,
        }
    ]
    return s


def test_run_accepts_properties_and_charges_the_tax(client: TestClient) -> None:
    r = client.post("/api/projection/run", json=_scenario())
    assert r.status_code == 200, r.text
    # The scenario has no timeline, so no residence profile is in force: no local hook runs and
    # no property tax is computed (documented limit of v1). Add a timeline for the charge.
    s = _scenario()
    s["location_timeline"] = [{"location_id": "us-id-mccall", "start_year": 2026}]
    row = client.post("/api/projection/run", json=s).json()["rows"][0]
    assert row["local"]["asset_taxes"]["property_tax:lot"] == "1880.00"
    assert any(t["step"] == "property_tax:lot" for t in row["trace"])


def test_invalid_location_id_gives_a_clear_validation_error(client: TestClient) -> None:
    r = client.post("/api/projection/run", json=_scenario(location_id="nowhere"))
    assert r.status_code == 422
    msgs = " ".join(e["msg"] for e in r.json()["detail"])
    assert "properties[lot]: no location profile 'nowhere'" in msgs


def test_duplicate_property_ids_are_rejected(client: TestClient) -> None:
    s = _scenario()
    s["properties"].append(copy.deepcopy(s["properties"][0]))
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    assert "property ids must be unique" in " ".join(e["msg"] for e in r.json()["detail"])


def test_properties_round_trip_through_a_saved_version(client: TestClient) -> None:
    r = client.post("/api/plans", json={"name": "Props", "scenario": _scenario(sold_year=2040)})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    v = client.get(f"/api/plans/{pid}/versions/1").json()
    assert v["schema_version"] == SCHEMA_VERSION
    (prop,) = v["scenario"]["properties"]
    assert prop["id"] == "lot" and prop["sold_year"] == 2040 and prop["rented"] is False
    assert prop["location_id"] == "us-id-mccall" and prop["value"] == "400000.00"
