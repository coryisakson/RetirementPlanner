"""After-tax (mega-backdoor) plan fields: saved versions round-trip them unchanged, and the
projection response carries the per-account contribution split the UI breakdown reads (the
`contribution_<account id>` trace entry of each year row)."""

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


def _after_tax_scenario() -> dict[str, Any]:
    s = copy.deepcopy(sample_scenario())
    plan = next(p for p in s["accounts"] if p["account"]["id"] == "alex-401k")
    plan["account"].update(
        {
            "features": {
                "allows_after_tax": True,
                "allows_in_plan_roth_conversion": True,
                "allows_roth_employer_contributions": False,
            },
            "after_tax_basis": "12000.00",
            "after_tax_earnings": "3400.00",
        }
    )
    plan["contributions"]["after_tax"] = "50000.00"
    return s


def _plan(scenario: dict[str, Any]) -> dict[str, Any]:
    plans: list[dict[str, Any]] = scenario["accounts"]
    return next(p for p in plans if p["account"]["id"] == "alex-401k")


def test_after_tax_fields_round_trip_through_a_version(client: TestClient) -> None:
    sent = _after_tax_scenario()
    r = client.post("/api/plans", json={"name": "Mega", "scenario": sent})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = client.post(f"/api/plans/{pid}/versions", json={"scenario": sent, "note": "again"})
    assert r.status_code == 201, r.text
    n = r.json()["number"]
    for number in (1, n):
        got = _plan(client.get(f"/api/plans/{pid}/versions/{number}").json()["scenario"])
        assert got["account"]["features"] == _plan(sent)["account"]["features"]
        assert got["account"]["after_tax_basis"] == "12000.00"
        assert got["account"]["after_tax_earnings"] == "3400.00"
        assert got["contributions"]["after_tax"] == "50000.00"
    # What comes back saves again unchanged (no dropped or renamed fields; extras are rejected).
    back = client.get(f"/api/plans/{pid}/versions/{n}").json()["scenario"]
    r = client.post(f"/api/plans/{pid}/versions", json={"scenario": back})
    assert r.status_code == 201, r.text
    assert client.get(f"/api/plans/{pid}/versions/{r.json()['number']}").json()["scenario"] == back


def test_projection_exposes_the_contribution_split(client: TestClient) -> None:
    r = client.post("/api/projection/run", json=_after_tax_scenario())
    assert r.status_code == 200, r.text
    first = r.json()["rows"][0]
    entry = next(t for t in first["trace"] if t["step"] == "contribution_alex-401k")
    lines = {k: Decimal(v) for k, v in entry["lines"].items()}
    for key in (
        "requested",
        "accepted",
        "excess",
        "pre_tax",
        "roth",
        "after_tax",
        "employer_pre_tax",
        "employer_roth",
    ):
        assert key in lines
    limit = Decimal(entry["rules"]["contributions.defined_contribution_415c"])
    deferral = lines["pre_tax"] + lines["roth"]
    employer = lines["employer_pre_tax"] + lines["employer_roth"]
    assert lines["accepted"] == deferral + employer + lines["after_tax"]
    assert lines["requested"] == lines["accepted"] + lines["excess"]
    # 24,000 deferral + 7,500 match + 50,000 after-tax is over 415(c): after-tax is cut first.
    assert lines["excess"] > 0 and "415(c) annual additions limit reached" in entry["description"]
    assert employer + lines["after_tax"] <= limit
    assert Decimal(first["contributions"]) >= lines["accepted"]


def test_projection_exposes_the_in_plan_conversion(client: TestClient) -> None:
    """Ticked: year 1 converts the opening 15,400 plus the year's accepted after-tax money; the
    trace carries the figures the Show-math panel reads."""
    r = client.post("/api/projection/run", json=_after_tax_scenario())
    assert r.status_code == 200, r.text
    first = r.json()["rows"][0]
    split = next(t for t in first["trace"] if t["step"] == "contribution_alex-401k")
    entry = next(t for t in first["trace"] if t["step"] == "roth_conversion_alex-401k")
    lines = {k: Decimal(v) for k, v in entry["lines"].items()}
    assert lines["requested"] == lines["accepted"]
    assert lines["basis"] + lines["earnings_taxed"] == lines["accepted"]
    assert lines["basis"] == Decimal("12000") + Decimal(split["lines"]["after_tax"])
    assert lines["earnings_taxed"] == Decimal("3400")
    # Unticked: no conversion entry at all.
    off = _after_tax_scenario()
    _plan(off)["account"]["features"]["allows_in_plan_roth_conversion"] = False
    r = client.post("/api/projection/run", json=off)
    assert r.status_code == 200, r.text
    assert not any(t["step"].startswith("roth_conversion") for t in r.json()["rows"][0]["trace"])
