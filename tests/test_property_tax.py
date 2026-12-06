"""A2: property tax per owned property (synthetic values only).

Rule under test: tax = the property's OWN location profile `asset_taxes.home_property_rate` x
indexed value, USD, every year owned, no homeowner exemption, not waived by a special regime.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
RATE = D("0.0047")  # rules/locations/us-id-mccall.yaml asset_taxes.home_property_rate
KEY = "property_tax:lot"


def _stuttgart() -> dict[str, Any]:
    data = SEEDS["de-stuttgart"].model_dump(mode="json")
    # Test fixture only: a care-insurance rate so Stuttgart runs (mechanics, not a tax fact).
    data["health"]["components"][2]["rate"] = {
        "value": "0",
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    data["asset_taxes"]["home_base_amount"] = "0"
    return data


def _prop(pid: str = "lot", **kw: Any) -> dict[str, Any]:
    return {
        "id": pid,
        "label": "Synthetic lot",
        "location_id": "us-id-mccall",
        "value": "400000.00",
        "growth": "0",
        **kw,
    }


def _scenario(properties: list[dict[str, Any]], **update: Any) -> Scenario:
    data = sample_scenario()
    data.update(
        locations=[_stuttgart(), SEEDS["us-id-mccall"].model_dump(mode="json")],
        location_timeline=[{"location_id": "de-stuttgart", "start_year": 2026}],
        assumptions={**data["assumptions"], "fx": {"EUR": "1.0957"}},
        end_year=2031,
        properties=properties,
    )
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


def _taxes(s: Scenario, key: str = KEY) -> list[Decimal]:
    rows = project(s, RULES).rows
    assert all(r.local is not None for r in rows)
    return [r.local.asset_taxes.get(key, D(0)) for r in rows if r.local]


def test_stuttgart_resident_pays_mccall_property_tax_in_usd() -> None:
    # 400,000 x 0.0047 = 1,880.00 USD a year; no FX applied (rate x US-dollar value).
    assert _taxes(_scenario([_prop()])) == [D("1880.00")] * 6


def test_trace_step_and_totals() -> None:
    res = project(_scenario([_prop()]), RULES)
    row = res.rows[0]
    assert row.local is not None
    step = next(t for t in row.local.trace if t.step == KEY)
    assert step.lines["value"] == D("400000.00") and step.lines["property_tax"] == D("1880.00")
    assert any("home_property_rate" in k for k in step.rules)
    # The year table's "show the math" reads row.trace: per-property tax needs no new column.
    assert any(t.step == KEY for t in row.trace)
    assert row.asset_tax == row.local.asset_tax
    assert row.local.asset_tax >= D("1880.00")
    assert res.summary.lifetime_asset_tax >= D("1880.00") * 6


def test_charge_is_added_to_the_cash_need() -> None:
    without = project(_scenario([]), RULES)
    with_prop = project(_scenario([_prop()]), RULES)
    a, b = without.rows[0].local, with_prop.rows[0].local
    assert a is not None and b is not None
    assert b.asset_tax - a.asset_tax == D("1880.00")
    # The cash comes out of the accounts, so the year ends with less (second-order effects such
    # as health cost on the larger withdrawals mean net_cost need not move by exactly the tax).
    assert with_prop.rows[0].end_total < without.rows[0].end_total
    assert b.net_cost > a.net_cost
    assert (
        with_prop.summary.lifetime_asset_tax - without.summary.lifetime_asset_tax
        == D("1880.00") * 6
    )


def test_value_is_indexed_by_growth() -> None:
    t = _taxes(_scenario([_prop(growth="0.10")]))
    assert t[0] == D("1880.00")
    assert t[1] == D("2068.00")  # 400,000 x 1.10 x 0.0047
    assert t[2] == D("2274.80")  # 400,000 x 1.21 x 0.0047


def test_growth_none_follows_inflation() -> None:
    s = _scenario([_prop(growth=None)])
    t = _taxes(s)
    infl = s.assumptions.inflation
    assert t[0] == D("1880.00")
    assert t[1] > t[0] and abs(t[1] - D("1880.00") * (1 + infl)) < D("1.00")


def test_sold_year_stops_the_tax() -> None:
    t = _taxes(_scenario([_prop(sold_year=2029)]))
    assert t == [D("1880.00")] * 3 + [D(0)] * 3


def test_rented_is_not_taxed_and_leaves_a_trace_note() -> None:
    s = _scenario([_prop(rented=True)])
    assert _taxes(s) == [D(0)] * 6
    row = project(s, RULES).rows[0]
    assert row.local is not None
    note = next(t for t in row.local.trace if t.step == KEY)
    assert "rent" in note.description.lower() and "property_tax" not in note.lines


def test_two_properties_in_two_profiles_are_both_charged() -> None:
    other = SEEDS["us-id-mccall"].model_dump(mode="json")
    other["id"] = "us-id-other"
    other["asset_taxes"]["home_property_rate"]["value"] = "0.01"
    s = _scenario(
        [_prop("lot"), _prop("cabin", location_id="us-id-other", value="100000.00")],
        locations=[_stuttgart(), SEEDS["us-id-mccall"].model_dump(mode="json"), other],
    )
    assert _taxes(s, "property_tax:lot") == [D("1880.00")] * 6
    assert _taxes(s, "property_tax:cabin") == [D("1000.00")] * 6


def test_no_homeowner_exemption_even_when_living_in_the_same_profile() -> None:
    # Resident in McCall too: the `home` would get the 50% / cap exemption; a property gets none.
    s = _scenario(
        [_prop()],
        locations=[SEEDS["us-id-mccall"].model_dump(mode="json")],
        location_timeline=[{"location_id": "us-id-mccall", "start_year": 2026}],
    )
    assert _taxes(s) == [D("1880.00")] * 6


def test_not_waived_by_a_special_regime() -> None:
    sul = SEEDS["it-sulmona"].model_dump(mode="json")
    for item in sul["special_regime"]["checklist"]:
        item["ticked"] = True
    s = _scenario(
        [_prop()],
        locations=[sul, SEEDS["us-id-mccall"].model_dump(mode="json")],
        location_timeline=[{"location_id": "it-sulmona", "start_year": 2026}],
        end_year=2030,
    )
    rows = project(s, RULES).rows
    assert all(r.regime is not None and r.local is not None for r in rows)  # regime is active
    assert all(r.local.asset_taxes.get("financial_assets", D(0)) == 0 for r in rows if r.local)
    assert _taxes(s) == [D("1880.00")] * 5


def test_no_properties_changes_nothing_in_the_dump() -> None:
    base = project(_scenario([]), RULES).model_dump(mode="json")
    again = project(_scenario([]), RULES).model_dump(mode="json")
    assert base == again
    assert all(
        not k.startswith("property_tax:") for r in base["rows"] for k in r["local"]["asset_taxes"]
    )
