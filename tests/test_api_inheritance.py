"""Step 11 through the API and the analysis layers: schema v6 -> v7 migration, run results and
headlines with net to heirs, the comparison rows and weight, the heirs lever and the optimizer's
net-to-heirs value measure."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.optimize import OptimizerRequest, optimize_roth
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import ComparisonWeights
from planner_engine.recommend.compare import compare_scenarios
from planner_engine.recommend.levers import analyze_levers
from premium_off import premiums_excluded


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def with_deaths(data: dict[str, Any] | None = None) -> dict[str, Any]:
    d = copy.deepcopy(data or sample_scenario())
    d["taxpayer"]["death_year"] = 2050
    d["spouse"]["death_year"] = 2055
    return d


def v6_plan() -> dict[str, Any]:
    """A step 10/9b-era plan: no death years, no estate, the old German inheritance stub and a
    null Idaho stub in its profile copies."""
    v6 = copy.deepcopy(sample_scenario())
    v6.pop("estate")
    for p in v6["locations"]:
        if p["id"] == "de-stuttgart":
            leaf = {"source": "https://x.de", "verified": "2026-11-30"}
            p["inheritance"]["exemptions"] = [
                {"relationship": r, "exemption": {"value": v, **leaf}}
                for r, v in (
                    ("spouse", 500000),
                    ("child", 400000),
                    ("grandchild", 200000),
                    ("other class I", 100000),
                    ("class II", 20000),
                    ("class III", 20000),
                )
            ]  # fmt: skip
        if p["id"] == "us-id-mccall":
            p["inheritance"] = {
                "note": "Stub",
                "exemptions": [],
                "bands": {"value": None, "todo": "TODO(verify) Idaho"},
            }
    return v6


def test_schema_v6_plan_loads_and_projects_unchanged() -> None:
    assert SCHEMA_VERSION >= 7  # step 12 bumped it to 8 (spending strategy, market model)
    v6 = v6_plan()
    v7 = upgrade_scenario(v6, 6)
    de = next(p for p in v7["locations"] if p["id"] == "de-stuttgart")["inheritance"]
    assert [(r["relationship"], r["tax_class"]) for r in de["exemptions"]] == [
        ("spouse", "I"),
        ("child", "I"),
        ("grandchild", "I"),
        ("parent", "I"),
        ("sibling", "II"),
        ("niece_nephew", "II"),
        ("other", "III"),
    ]
    idaho = next(p for p in v7["locations"] if p["id"] == "us-id-mccall")["inheritance"]
    assert idaho["bands"]["value"] == [] and idaho["bands"]["source"].startswith("https://tax.")
    rules = verified_rules(rules_dir())
    old = project(Scenario.model_validate(v6), rules)
    new = project(Scenario.model_validate(v7), rules)
    assert old.rows == new.rows and old.summary == new.summary
    assert new.inheritance is None and new.summary.net_to_heirs is None  # no heirs in v6


def test_import_of_a_v6_file_is_upgraded(client: TestClient) -> None:
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Pre-11"},
        "versions": [
            {
                "number": 1,
                "schema_version": 6,
                "created_at": "2026-11-30T00:00:00Z",
                "scenario": v6_plan(),
            }
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    stored = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    assert "estate" not in stored["scenario"] or stored["scenario"]["estate"]["heirs"] == []


def test_run_and_headline_show_net_to_heirs(client: TestClient) -> None:
    r = client.post("/api/projection/run", json=with_deaths())
    assert r.status_code == 200, r.text
    body = r.json()
    s = body["summary"]
    assert s["deaths"] == {"taxpayer": 2050, "spouse": 2055}
    assert Decimal(s["gross_estate"]) == Decimal(s["net_to_heirs"]) + Decimal(
        s["tax_on_heirs"]
    ) + Decimal(body["inheritance"]["debts"])
    events = body["inheritance"]["events"]
    assert [e["year"] for e in events] == [2050, 2055]
    assert events[0]["survivor"] == "spouse" and events[1]["heirs"]
    plan = client.post("/api/plans", json={"name": "Heirs", "scenario": with_deaths()}).json()
    pid = plan["id"]
    plain = sample_scenario()
    assert client.post(f"/api/plans/{pid}/versions", json={"scenario": plain}).status_code == 201
    d = client.get(f"/api/plans/{pid}/diff?a=1&b=2&results=true").json()
    assert d["results"]["a"]["headline"]["net_to_heirs"] == s["net_to_heirs"]
    assert d["results"]["b"]["headline"]["net_to_heirs"] is not None


def test_comparison_has_net_to_heirs_rows_and_weight() -> None:
    rules = verified_rules(rules_dir())
    base = project(Scenario.model_validate(with_deaths()), rules)
    conv = with_deaths()
    conv["strategy"]["roth_conversion"] = {"kind": "fill_to_bracket", "ceiling": "bracket_12"}
    other = project(Scenario.model_validate(conv), rules)
    only_heirs = ComparisonWeights(
        tax=Decimal(0),
        cliff_costs=Decimal(0),
        after_tax_value=Decimal(0),
        shortfall_years=Decimal(0),
        net_to_heirs=Decimal(1),
    )
    c = compare_scenarios([("plain", base), ("convert 12%", other)], only_heirs)
    by = {m.key: m for m in c.metrics}
    assert by["net_to_heirs_real"].weight_key == "net_to_heirs"
    assert by["tax_on_heirs"].values == (base.summary.tax_on_heirs, other.summary.tax_on_heirs)
    best = max((0, 1), key=lambda i: by["net_to_heirs_real"].values[i] or 0)
    assert c.overall_winner == best


def test_heirs_lever_runs_with_heirs_and_reports_the_change() -> None:
    rules = verified_rules(rules_dir())
    a = analyze_levers(Scenario.model_validate(with_deaths()), rules)
    heirs = [x for x in a.rows if x.lever == "heirs"]
    assert len(heirs) == 2 and all(x.ran for x in heirs)
    assert all(
        x.net_to_heirs_change is not None and x.tax_on_heirs_change is not None for x in heirs
    )
    # With the sample's ACA and Medicare premiums charged (schema 26) the pre-tax money is spent
    # before the last death, so converting leaves nothing less to tax: no change in heirs' tax.
    assert all((x.tax_on_heirs_change or 0) <= 0 for x in heirs)
    # Converting past the RMD start leaves less pre-tax money: less tax on the heirs (this was the
    # pinned story before premiums were charged, and holds with the charge excluded).
    with premiums_excluded():
        old = analyze_levers(Scenario.model_validate(with_deaths()), rules)
    assert all((x.tax_on_heirs_change or 0) < 0 for x in old.rows if x.lever == "heirs")
    no_heirs = with_deaths()
    no_heirs["estate"]["heirs"] = []
    b = analyze_levers(Scenario.model_validate(no_heirs), rules)
    na = [x for x in b.rows if x.lever == "heirs"]
    assert na and all(not x.ran and x.not_applicable for x in na)


def test_optimizer_can_weight_net_to_heirs() -> None:
    rules = verified_rules(rules_dir())
    s = Scenario.model_validate(with_deaths())
    req = OptimizerRequest(
        ending_value_weight=Decimal(1),
        value_measure="net_to_heirs",
        levels=("bracket_12",),
        max_evaluations=12,
        max_passes=0,
    )
    out = optimize_roth(s, rules, req)
    assert out.after.net_to_heirs is not None
    assert out.after_objective == -out.after.net_to_heirs
    assert all(c.net_to_heirs is not None for c in out.candidates)
    assert "net to heirs" in out.reason


def test_run_lists_properties_in_the_heirs_breakdown_and_notes(client: TestClient) -> None:
    data = with_deaths()
    data["properties"] = [
        {
            "id": "lot",
            "label": "Synthetic lot",
            "location_id": "us-id-mccall",
            "value": "400000.00",
            "growth": "0",
            "rented": True,
        }
    ]
    plain = client.post("/api/projection/run", json=with_deaths()).json()
    body = client.post("/api/projection/run", json=data).json()
    last = body["inheritance"]["events"][1]
    lines = [a for h in last["heirs"] for a in h["accounts"] if a["kind"] == "property"]
    assert sum(Decimal(a["value"]) for a in lines) == Decimal("400000.00")
    assert any(
        "Properties: Synthetic lot" in n for e in body["inheritance"]["events"] for n in e["notes"]
    )
    # Gross estate and net to heirs in the summary include the property (no tax at this size).
    for key in ("gross_estate", "net_to_heirs"):
        diff = Decimal(body["summary"][key]) - Decimal(plain["summary"][key])
        assert diff == Decimal("400000.00"), key
