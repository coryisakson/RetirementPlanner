"""Locations slice L-S5 (locations-ui.md §2.4): places in a plan.

The plan's copy of a place is checked on the server (`POST /api/locations/inspect`, nothing is
saved) so its card can say "Ready" or "N to fill in" with plain labels and the kind of box each
value needs. A value the user fills in is stored as `{value, source: "Provided by you, <date>",
verified: <date>}`, which the profile schema accepts and the run then uses.

No results change: the endpoint writes nothing and the engine is untouched, so the sample plan's
projection fingerprints pinned in tests/test_locations_ls1.py (recorded at 50686c9) still hold.
Only applying a library update (a user action, D-L7) changes what a plan runs.
"""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from tests.test_locations_ls1 import SAVED, SAVED_WITH_MOVE, _fingerprint

from planner_api.main import create_app
from planner_api.sample import sample_scenario
from planner_engine.locations import LocationProfile


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _seed(client: TestClient, pid: str) -> dict[str, Any]:
    return next(
        e["profile"] for e in client.get("/api/locations").json() if e["profile"]["id"] == pid
    )


def test_inspect_lists_a_plan_copys_empty_values_with_labels_and_kinds(
    client: TestClient,
) -> None:
    r = client.post("/api/locations/inspect", json=_seed(client, "it-sulmona"))
    assert r.status_code == 200, r.text
    items = {u["path"]: u for u in r.json()["unverified"]}
    first = items["inheritance.exemptions[0].exemption"]
    assert first["label"] == "Inheritance allowance (1)"
    assert first["kind"] == "amount"
    assert items["inheritance.bands"]["kind"] == "other"  # a table: not a single box
    assert "medicaid_expansion" not in items  # abroad: not a value to check


def test_inspect_kinds_for_yes_no_and_rates(client: TestClient) -> None:
    us = copy.deepcopy(_seed(client, "us-id-mccall"))
    us["medicaid_expansion"] = {"value": None, "todo": "TODO(verify) not looked up"}
    r = client.post("/api/locations/inspect", json=us)
    kinds = {u["path"]: u["kind"] for u in r.json()["unverified"]}
    assert kinds["medicaid_expansion"] == "yes_no"
    de = copy.deepcopy(_seed(client, "de-stuttgart"))
    de["health"]["components"][0]["rate"] = {"value": None, "todo": "TODO(verify) test"}
    r = client.post("/api/locations/inspect", json=de)
    kinds = {u["path"]: u["kind"] for u in r.json()["unverified"]}
    assert kinds["health.components[0].rate"] == "rate"


def test_inspect_saves_nothing(client: TestClient) -> None:
    before = client.get("/api/locations").json()
    p = {**_seed(client, "it-sulmona"), "id": "it-test-plan-copy"}
    assert client.post("/api/locations/inspect", json=p).status_code == 200
    assert client.get("/api/locations").json() == before


def test_a_value_provided_by_you_runs_and_is_no_longer_to_fill_in(client: TestClient) -> None:
    p = copy.deepcopy(_seed(client, "it-sulmona"))
    p["inheritance"]["exemptions"][0]["exemption"] = {
        "value": "1000000",
        "source": "Provided by you, 2026-12-29",
        "verified": "2026-12-29",
        "todo": None,
    }
    LocationProfile.model_validate(p)  # the schema accepts the stored shape
    paths = [u["path"] for u in client.post("/api/locations/inspect", json=p).json()["unverified"]]
    assert "inheritance.exemptions[0].exemption" not in paths
    assert "inheritance.exemptions[1].exemption" in paths


def test_saved_plans_project_byte_identically() -> None:
    sample = sample_scenario()
    assert _fingerprint(sample) == SAVED
    moved = {
        **sample,
        "location_timeline": [
            {"location_id": "us-id-mccall", "start_year": 2026},
            {"location_id": "de-stuttgart", "start_year": 2036},
        ],
    }
    assert _fingerprint(moved) == SAVED_WITH_MOVE
