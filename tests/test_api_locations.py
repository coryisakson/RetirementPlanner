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
from premium_off import premiums_excluded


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
    # The IRPEF table is filled (user-provided 2026-11-30); the succession tax is still null.
    # No US Medicaid flag for a place abroad (L-S1): it is not a value to check there.
    assert [u["path"] for u in sul["unverified"]] == [
        *(f"inheritance.exemptions[{i}].exemption" for i in range(7)),
        "inheritance.bands",
    ]
    schedule = sul["profile"]["local_tax"]["tables"][0]["schedule"]
    assert schedule["source"].startswith("Provided by Cory Isakson") and schedule["cross_check"]
    # Estimates an official source disagrees with run, but are listed as disputed.
    assert [d["path"] for d in sul["disputed"]] == [
        "local_tax.surcharges[0].rate",
        "local_tax.surcharges[1].rate",
    ]
    assert by_id["de-stuttgart"]["disputed"] == []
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
    assert float(rows[2032]["local_tax"]) > 0 and rows[2032]["location_id"] == "pt-lisbon"
    # Before the first entry the plan's location (McCall) is the tax home, not "nowhere".
    assert rows[2030]["location_id"] == "us-id-mccall" and float(rows[2030]["local_tax"]) > 0
    assert rows[2032]["currency"] == "EUR"
    assert client.delete("/api/locations/pt-lisbon").status_code == 204
    assert client.get("/api/locations/pt-lisbon").status_code == 404


def test_timeline_comparison_lists_blocked_timelines(client: TestClient) -> None:
    s = sample_scenario()
    # The Stuttgart seed no longer blocks (care rate filled 2026-11-30); an older plan copy with
    # the null rate still does, so the blocked listing is exercised with such a copy.
    old = copy.deepcopy(next(p for p in s["locations"] if p["id"] == "de-stuttgart"))
    old["id"] = "de-stuttgart-old"
    old["health"]["components"][2]["rate"] = {"value": None, "todo": "TODO(verify) care rate"}
    s["locations"].append(old)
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
            {
                "label": "McCall to 2035, then old Stuttgart copy",
                "timeline": [
                    {"location_id": "us-id-mccall", "start_year": 2026},
                    {"location_id": "de-stuttgart-old", "start_year": 2036},
                ],
            },
        ],
    }
    r = client.post("/api/strategies/timelines", json=body)
    assert r.status_code == 200, r.text
    rows = {x["label"]: x for x in r.json()["rows"]}
    assert rows["McCall forever"]["ran"] is True
    assert float(rows["McCall forever"]["lifetime_local_tax"]) > 0
    assert rows["McCall to 2035, then Stuttgart"]["ran"] is True  # was blocked before
    blocked = rows["McCall to 2035, then old Stuttgart copy"]
    assert blocked["ran"] is False
    assert any("de-stuttgart-old.health.components[2].rate" in p for p in blocked["blocked_paths"])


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
    with premiums_excluded():  # the 9a numbers: nothing charged for ACA or Medicare premiums yet
        old = project(Scenario.model_validate(v4), rules)
    assert (
        str(old.summary.lifetime_federal_tax) == "384419.00"
    )  # was 403189.00 before leftover income while working was spent
    # Schema 26 charges the sample's ACA and Medicare premiums: its savings run out sooner, so it
    # pays less federal tax over the run (352,839.00; the premiums themselves are not tax).
    charged = project(Scenario.model_validate(v4), rules)
    assert str(charged.summary.lifetime_federal_tax) == "352839.00"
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
    assert run["summary"]["lifetime_federal_tax"] == "352839.00"  # with premiums charged (26)
    assert run["summary"]["lifetime_local_tax"] == "0.00"


_V6_KEYS = {
    "estimate",
    "cross_check",
    "cross_check_url",
    "childless",
    "childless_rate",
    "childless_from_age",
    "home_multiplier",
    "home_base_amount",
}


def _v5_shape(node: Any) -> Any:
    """JSON without the keys schema 6 added (the shape a step 10 plan was saved in)."""
    if isinstance(node, dict):
        return {k: _v5_shape(v) for k, v in node.items() if k not in _V6_KEYS}
    if isinstance(node, list):
        return [_v5_shape(x) for x in node]
    return node


def test_schema_v5_plan_with_old_stuttgart_copy_loads_unchanged(client: TestClient) -> None:
    """A schema 5 plan saved before the location values were loaded: its Stuttgart copy has the
    null care rate and a null home_property_rate. It reads unchanged (v6 adds only optional
    fields) and still blocks on its own null; only the library seed was filled."""
    v5: dict[str, Any] = _v5_shape(copy.deepcopy(sample_scenario()))
    stut = next(p for p in v5["locations"] if p["id"] == "de-stuttgart")
    stut["health"]["components"][2]["rate"] = {"value": None, "todo": "TODO(verify) care rate"}
    stut["asset_taxes"] = {
        "home_property_rate": {"value": None, "todo": "TODO(verify) Grundsteuer"},
        "note": "old",
    }
    v5["location_timeline"] = [{"location_id": "de-stuttgart", "start_year": 2026}]
    v5["assumptions"]["fx"] = {"EUR": "1.0957"}
    assert upgrade_scenario(v5, 5, target=6) == v5  # later versions add step 11/12 sections
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Step 10 file"},
        "versions": [
            {"number": 1, "schema_version": 5, "created_at": "2026-11-30T00:00:00Z", "scenario": v5}
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    got = next(p for p in stored["scenario"]["locations"] if p["id"] == "de-stuttgart")
    assert got["health"]["components"][2]["rate"]["value"] is None
    run = client.post(f"/api/plans/{pid}/versions/1/run")
    assert run.status_code == 409, run.text
    assert "de-stuttgart.health.components[2].rate" in run.text
