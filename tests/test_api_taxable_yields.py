"""Brokerage yield inputs (`dividend_yield`, `qualified_dividend_share`, `realized_gain_yield`)
persist through a saved version; an account saved without `realized_gain_yield` loads with 0."""

from __future__ import annotations

import copy
from collections.abc import Iterator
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


def _brokerage(s: dict[str, Any]) -> dict[str, Any]:
    (acct,) = [p["account"] for p in s["accounts"] if p["account"]["kind"] == "taxable"]
    return acct  # type: ignore[no-any-return]


def test_yields_round_trip(client: TestClient) -> None:
    s = copy.deepcopy(sample_scenario())
    _brokerage(s).update(
        dividend_yield="0.02", qualified_dividend_share="0.8", realized_gain_yield="0.015"
    )
    r = client.post("/api/plans", json={"name": "Yields", "scenario": s})
    assert r.status_code == 201, r.text
    got = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()["scenario"]
    b = _brokerage(got)
    assert (b["dividend_yield"], b["qualified_dividend_share"], b["realized_gain_yield"]) == (
        "0.02",
        "0.8",
        "0.015",
    )


def test_missing_realized_gain_yield_defaults_to_zero(client: TestClient) -> None:
    s = copy.deepcopy(sample_scenario())
    assert "realized_gain_yield" not in _brokerage(s)
    r = client.post("/api/plans", json={"name": "Old", "scenario": s})
    assert r.status_code == 201, r.text
