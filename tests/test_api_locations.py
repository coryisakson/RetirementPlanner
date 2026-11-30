"""API (step 9b): location profile library, timeline comparison (unsaved and stored), mortgage
levers, and the schema v3 -> v4 migration (old plans project unchanged)."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.projection import Scenario, project


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def test_library_lists_seeds_with_unverified_values(client: TestClient) -> None:
    r = client.get("/api/locations")
    assert r.status_code == 200
    by_id = {e["profile"]["id"]: e for e in r.json()}
    assert set(by_id) == {"us-id-mccall", "it-sulmona", "de-stuttgart"}
    assert all(e["builtin"] for e in by_id.values())
    sul = by_id["it-sulmona"]
    assert any(u["path"] == "local_tax.tables[0].schedule" for u in sul["unverified"])
    assert any("Roth" in a for a in by_id["de-stuttgart"]["assumptions"])
    rate = by_id["us-id-mccall"]["profile"]["local_tax"]["tables"][0]["schedule"]
    assert rate["source"].startswith("https://tax.idaho.gov/")


def test_create_edit_delete_a_profile_from_scratch(client: TestClient) -> None:
    """BRIEF acceptance 13: a new profile without code changes, then used in a scenario."""
    new = {
        "id": "pt-lisbon",
        "name": "Lisbon (test)",
        "country": "PT",
        "currency": "EUR",
        "us_resident": False,
        "medicaid_expansion": {"value": None, "todo": "TODO(verify) n/a"},
        "local_tax": {
            "base": "local_income",
            "tables": [
                {
                    "tax_year": 2026,
                    "schedule": {
                        "value": {"kind": "brackets", "brackets": [{"over": 0, "rate": "0.10"}]},
                        "source": "https://example.invalid/user-entered",
                        "verified": "2026-11-30",
                    },
                }
            ],
            "income": {
                t: {"method": "schedule"}
                for t in (
                    "wages",
                    "pensions",
                    "pretax_distributions",
                    "roth_distributions",
                    "roth_conversions",
                    "social_security",
                    "interest_dividends",
                    "capital_gains",
                )
            },
            "foreign_tax_credit": True,
        },
        "health": {"kind": "none"},
    }
    assert client.post("/api/locations", json=new).status_code == 201
    assert client.post("/api/locations", json=new).status_code == 409
    seed = client.get("/api/locations/us-id-mccall").json()["profile"]
    assert client.post("/api/locations", json=seed).status_code == 409  # copy with a new id
    assert client.put("/api/locations/us-id-mccall", json=seed).status_code == 403
    edited = {**new, "name": "Lisbon"}
    r = client.put("/api/locations/pt-lisbon", json=edited)
    assert r.status_code == 200 and r.json()["profile"]["name"] == "Lisbon"
    # Use it in a scenario: a 10% local tax shows in the year table.
    s = sample_scenario()
    s["locations"].append(client.get("/api/locations/pt-lisbon").json()["profile"])
    s["location_timeline"] = [{"location_id": "pt-lisbon", "start_year": 2031}]
    s["end_year"] = 2033
    run = client.post("/api/projection/run", json=s)
    assert run.status_code == 200, run.text
    rows = {x["year"]: x for x in run.json()["rows"]}
    assert float(rows[2030]["local_tax"]) == 0 and float(rows[2032]["local_tax"]) > 0
    assert rows[2032]["currency"] == "EUR"
    assert client.delete("/api/locations/pt-lisbon").status_code == 204
    assert client.get("/api/locations/pt-lisbon").status_code == 404


def test_timeline_comparison_lists_blocked_timelines(client: TestClient) -> None:
    s = sample_scenario()
    body = {
        "scenario": s,
        "candidates": [
            {
                "label": "McCall forever",
                "timeline": [{"location_id": "us-id-mccall", "start_year": 2026}],
            },
            {
                "label": "McCall to 2035, then Stuttgart",
                "timeline": [
                    {"location_id": "us-id-mccall", "start_year": 2026},
                    {"location_id": "de-stuttgart", "start_year": 2036},
                ],
            },
        ],
    }
    r = client.post("/api/strategies/timelines", json=body)
    assert r.status_code == 200, r.text
    rows = {x["label"]: x for x in r.json()["rows"]}
    assert rows["McCall forever"]["ran"] is True
    assert float(rows["McCall forever"]["lifetime_local_tax"]) > 0
    blocked = rows["McCall to 2035, then Stuttgart"]
    assert blocked["ran"] is False
    assert any("de-stuttgart.health.components[2].rate" in p for p in blocked["blocked_paths"])
    assert r.json()["best"] == "McCall forever"


def test_stored_timeline_comparison_and_mortgage_levers(client: TestClient) -> None:
    s = sample_scenario()
    s["end_year"] = 2040
    s["mortgage"] = {
        "balance": "250000.00",
        "annual_rate": "0.065",
        "monthly_payment": "1900.00",
        "remaining_months": 240,
    }
    pid = client.post("/api/plans", json={"name": "M", "scenario": s}).json()["id"]
    t = client.post(f"/api/plans/{pid}/versions/1/timelines")
    assert t.status_code == 201, t.text
    assert client.get(f"/api/plans/{pid}/versions/1/timelines").json() == t.json()
    lev = client.post("/api/strategies/levers", json={"scenario": s})
    assert lev.status_code == 200, lev.text
    mort = [x for x in lev.json()["rows"] if x["lever"] == "mortgage"]
    labels = {x["label"] for x in mort}
    assert "Prepay $500/month of principal" in labels
    assert any(lb.startswith("Pay off the mortgage in 2027 from brokerage") for lb in labels)
    payoff = next(x for x in mort if "from brokerage" in x["label"])
    assert payoff["ran"] and float(payoff["mortgage_interest_change"]) < 0


def test_schema_v3_plan_loads_unchanged(client: TestClient) -> None:
    """A step 9a (schema 3) scenario has no locations, timeline, mortgage, home or FX: v4 adds
    empty ones and the projection is exactly the 9a one."""
    assert SCHEMA_VERSION >= 4  # step 10 bumped it to 5 (comparison weights); v3 upgrades
    v3: dict[str, Any] = copy.deepcopy(sample_scenario())
    for key in ("locations", "location_timeline", "mortgage", "home"):
        v3.pop(key)
    v3["assumptions"].pop("fx")
    v4 = upgrade_scenario(v3, 3)
    assert v4["locations"] == [] and v4["location_timeline"] == [] and v4["mortgage"] is None
    assert v4["assumptions"]["fx"] == {} and "locations" not in v3
    rules = verified_rules(rules_dir())
    old = project(Scenario.model_validate(v4), rules)
    assert str(old.summary.lifetime_federal_tax) == "403189.00"
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Step 9a file"},
        "versions": [
            {"number": 1, "schema_version": 3, "created_at": "2026-11-30T00:00:00Z", "scenario": v3}
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    run = client.post(f"/api/plans/{pid}/versions/1/run").json()
    assert run["summary"]["lifetime_federal_tax"] == "403189.00"
    assert run["summary"]["lifetime_local_tax"] == "0.00"
