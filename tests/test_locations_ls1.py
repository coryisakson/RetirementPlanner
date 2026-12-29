"""Locations slice L-S1 (locations-ui.md): stop silent moves and invented places.

L-S1 changes what new plans and new items start with (web) and what the library lists as values
to check. It must not change any saved plan's results: the projection fingerprints below were
recorded at 50686c9, before L-S1, from the sample plan as saved (all three seed places, no
timeline) and the same plan with a saved move (McCall, then Stuttgart from 2036, today's
generated comparison option). If an engine change moves them on purpose, update them in the same
commit with the reason.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import compute_projection
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario

SAVED = "fa2abe11e194519ecd8fa94aced127658c32f6126ca80230e4d287231636ac0a"
SAVED_WITH_MOVE = "5b2e2945cec9e4899f2fcb1b11565a61d0860827eaca6e609d95ed0bca380da6"


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _fingerprint(data: dict[str, Any]) -> str:
    result = compute_projection(Scenario.model_validate(data))
    return hashlib.sha256(result.model_dump_json().encode()).hexdigest()


def test_saved_plans_project_byte_identically() -> None:
    sample = sample_scenario()
    # D-L2: the sample keeps its three places as a showcase; only new wizard plans drop them.
    assert [p["id"] for p in sample["locations"]] == ["de-stuttgart", "it-sulmona", "us-id-mccall"]
    assert _fingerprint(sample) == SAVED
    moved = {
        **sample,
        "location_timeline": [
            {"location_id": "us-id-mccall", "start_year": 2026},
            {"location_id": "de-stuttgart", "start_year": 2036},
        ],
    }
    assert _fingerprint(moved) == SAVED_WITH_MOVE


def test_library_skips_medicaid_for_places_abroad(client: TestClient) -> None:
    by_id = {e["profile"]["id"]: e for e in client.get("/api/locations").json()}
    for pid in ("de-stuttgart", "it-sulmona"):
        assert not by_id[pid]["profile"]["us_resident"]
        assert by_id[pid]["profile"]["medicaid_expansion"]["value"] is None  # still in the data
        assert "medicaid_expansion" not in [u["path"] for u in by_id[pid]["unverified"]]


def test_library_still_flags_medicaid_for_a_us_place(client: TestClient) -> None:
    seed = next(
        e["profile"]
        for e in client.get("/api/locations").json()
        if e["profile"]["id"] == "us-id-mccall"
    )
    unknown = {
        **seed,
        "id": "us-test-unknown",
        "name": "Unknown state (test)",
        "medicaid_expansion": {"value": None, "todo": "TODO(verify) not looked up"},
    }
    r = client.post("/api/locations", json=unknown)
    assert r.status_code in (200, 201), r.text
    assert "medicaid_expansion" in [u["path"] for u in r.json()["unverified"]]
