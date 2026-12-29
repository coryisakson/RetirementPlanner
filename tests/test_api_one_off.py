"""One-time spending items: saved versions round-trip `spending.one_off` unchanged (plan 8's shape:
nominal amount strings, blank labels), a scenario without the key saves the same as one with an
empty list, and the projection response carries the fields the UI's spending split reads
(`spending`, `base_spending`, `housing_cost`, `inheritance_tax_paid` and the `spending` trace
entry's `one_off` line)."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import sample_scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


# Plan 8's real items: 30000.00 in 2027 growing 2.5% a year to 61392.22 in 2056, no labels.
PLAN8_ONE_OFF = [
    {"year": 2027 + i, "amount": f"{round(3_000_000 * 1.025**i) / 100:.2f}", "label": ""}
    for i in range(30)
]


def _scenario(one_off: list[dict[str, Any]] | None) -> dict[str, Any]:
    s = copy.deepcopy(sample_scenario())
    if one_off is None:
        del s["spending"]["one_off"]
    else:
        s["spending"]["one_off"] = one_off
    return s


def test_plan8_fixture_shape() -> None:
    assert PLAN8_ONE_OFF[0] == {"year": 2027, "amount": "30000.00", "label": ""}
    assert PLAN8_ONE_OFF[-1] == {"year": 2056, "amount": "61392.22", "label": ""}


def test_one_off_round_trips_through_a_version(client: TestClient) -> None:
    sent = _scenario(PLAN8_ONE_OFF)
    r = client.post("/api/plans", json={"name": "One-offs", "scenario": sent})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    got = client.get(f"/api/plans/{pid}/versions/1").json()["scenario"]
    assert got["spending"]["one_off"] == PLAN8_ONE_OFF
    # A draft and a new version from what came back keep it unchanged. (The draft carries another
    # name: a draft equal to its version is dropped.)
    edited = {**got, "name": "Edited"}
    r = client.put(f"/api/plans/{pid}/draft", json={"scenario": edited, "base_version": 1})
    assert r.status_code == 200, r.text
    assert client.get(f"/api/plans/{pid}").json()["draft"]["scenario"] == edited
    r = client.post(f"/api/plans/{pid}/versions", json={"scenario": got})
    assert r.status_code == 201, r.text
    assert client.get(f"/api/plans/{pid}/versions/2").json()["scenario"] == got


def test_absent_one_off_saves_as_an_empty_list(client: TestClient) -> None:
    stored = []
    for one_off in (None, []):
        r = client.post("/api/plans", json={"name": "Old", "scenario": _scenario(one_off)})
        assert r.status_code == 201, r.text
        v = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()["scenario"]
        stored.append(v)
    assert stored[0] == stored[1]
    assert stored[0]["spending"]["one_off"] == []


def test_projection_exposes_the_spending_split(client: TestClient) -> None:
    one_off = [{"year": 2027, "amount": "30000.00", "label": ""}]
    r = client.post("/api/projection/run", json=_scenario(one_off))
    assert r.status_code == 200, r.text
    rows = {row["year"]: row for row in r.json()["rows"]}
    split = {}
    for year in (2027, 2028):
        row = rows[year]
        entry = next(t for t in row["trace"] if t["step"] == "spending")
        living = next((t for t in row["trace"] if t["step"] == "living_cost"), None)
        parts = (
            Decimal(row["base_spending"]),
            Decimal(entry["lines"]["one_off"]),
            Decimal(row["inheritance_tax_paid"]),
            Decimal(row["housing_cost"]),
            Decimal(living["lines"]["baseline_change"]) + Decimal(living["lines"]["extra"])
            if living
            else Decimal(0),
        )
        assert Decimal(row["spending"]) == sum(parts)
        split[year] = parts
    assert split[2027][1] == Decimal("30000.00")
    assert split[2028][1] == 0
