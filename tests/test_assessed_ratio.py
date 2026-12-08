"""J3: assessed-to-market ratio for property and home tax (synthetic values only).

Rules under test: counties tax ASSESSED value = market value x `assessed_ratio` (default 1).
Properties: tax = rate x (value x ratio), no exemption. Home: the ratio is applied BEFORE the
homeowner exemption (Idaho: 50% of the assessed value, capped), and before the foreign-property
(IVIE) rate; a Messbetrag-based tax (Grundsteuer) does not read the value at all. The estate
always uses MARKET value.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import HomePlan, PropertyPlan

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
RATE = D("0.0047")  # rules/locations/us-id-mccall.yaml asset_taxes.home_property_rate


def _prop(**kw: Any) -> dict[str, Any]:
    return {
        "id": "lot",
        "label": "Synthetic lot",
        "location_id": "us-id-mccall",
        "value": "400000.00",
        "growth": "0",
        **kw,
    }


def _home(value: str, **kw: Any) -> dict[str, Any]:
    return {"value": value, "location_id": "us-id-mccall", "growth": "0", **kw}


def _scenario(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(
        locations=[SEEDS["us-id-mccall"].model_dump(mode="json")],
        location_timeline=[{"location_id": "us-id-mccall", "start_year": 2026}],
        end_year=2030,
    )
    data["taxpayer"]["death_year"] = 2029
    data["spouse"]["death_year"] = 2030
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


def _asset_tax(s: Scenario, key: str) -> D:  # type: ignore[valid-type]
    row = project(s, RULES).rows[0]
    assert row.local is not None
    return row.local.asset_taxes[key]


def test_property_tax_scales_with_the_ratio() -> None:
    full = _asset_tax(_scenario(properties=[_prop()]), "property_tax:lot")
    assert full == D("1880.00")  # 400,000 x 0.0047
    eighty = _asset_tax(_scenario(properties=[_prop(assessed_ratio="0.8")]), "property_tax:lot")
    assert eighty == D("1504.00")  # 320,000 x 0.0047 = 0.8 x 1,880.00
    assert eighty == full * D("0.8")


def test_property_trace_shows_market_ratio_assessed_rate_and_tax() -> None:
    res = project(_scenario(properties=[_prop(assessed_ratio="0.8")]), RULES)
    assert res.rows[0].local is not None
    step = next(t for t in res.rows[0].local.trace if t.step == "property_tax:lot")
    assert step.lines["value"] == D("400000.00")
    assert step.lines["assessed_ratio"] == D("0.8")
    assert step.lines["assessed_value"] == D("320000.00")
    assert step.lines["property_tax"] == D("1504.00")
    assert any("home_property_rate" in k for k in step.rules)


def test_ratio_one_property_trace_is_unchanged() -> None:
    res = project(_scenario(properties=[_prop()]), RULES)
    assert res.rows[0].local is not None
    step = next(t for t in res.rows[0].local.trace if t.step == "property_tax:lot")
    assert set(step.lines) == {"value", "property_tax"}


def test_home_exemption_is_applied_to_the_assessed_value() -> None:
    # Idaho: exempt 50% of the assessed value, up to 125,000. Home 100,000 at ratio 0.8:
    # assessed 80,000, exempt 40,000, taxed 40,000 x 0.0047 = 188.00 (ratio 1: 50,000 x 0.0047 =
    # 235.00, so exactly 0.8 x) when the cap does not bind.
    full = _asset_tax(_scenario(home=_home("100000.00")), "home_property")
    eighty = _asset_tax(_scenario(home=_home("100000.00", assessed_ratio="0.8")), "home_property")
    assert full == D("235.00") and eighty == D("188.00")


def test_home_exemption_cap_binds_on_the_assessed_value() -> None:
    # 400,000 at ratio 0.8: assessed 320,000, 50% = 160,000 capped at 125,000, taxed 195,000
    # x 0.0047 = 916.50 (ratio 1: 275,000 x 0.0047 = 1,292.50: not 0.8 x, the cap is a dollar cap).
    full = _asset_tax(_scenario(home=_home("400000.00")), "home_property")
    eighty = _asset_tax(_scenario(home=_home("400000.00", assessed_ratio="0.8")), "home_property")
    assert full == D("1292.50") and eighty == D("916.50")


def test_ratio_one_home_is_identical_to_no_field() -> None:
    a = project(_scenario(home=_home("400000.00")), RULES)
    b = project(_scenario(home=_home("400000.00", assessed_ratio="1")), RULES)
    assert a.model_dump_json() == b.model_dump_json()


def test_home_does_not_touch_the_progressive_local_base() -> None:
    # Regression: the home's assessed value once shadowed the progressive base in local_year.
    for ratio in ("1", "0.8"):
        with_home = project(_scenario(home=_home("400000.00", assessed_ratio=ratio)), RULES)
        without = project(_scenario(), RULES)
        # First year only: later years differ legitimately (the home's tax changes withdrawals).
        a, b = with_home.rows[0].local, without.rows[0].local
        assert a is not None and b is not None
        assert a.base_local == b.base_local


def test_estate_ignores_the_ratio() -> None:
    props = [_prop(rented=True)]
    market = project(_scenario(properties=props), RULES)
    assessed = project(_scenario(properties=[_prop(rented=True, assessed_ratio="0.5")]), RULES)
    assert market.inheritance and assessed.inheritance
    assert market.inheritance.gross_estate == assessed.inheritance.gross_estate
    home = project(_scenario(home=_home("400000.00")), RULES)
    home_r = project(_scenario(home=_home("400000.00", assessed_ratio="0.5")), RULES)
    assert home.inheritance and home_r.inheritance

    def home_line(res: Any) -> D:  # type: ignore[valid-type]
        last = res.inheritance.events[-1]
        return sum((a.value for h in last.heirs for a in h.accounts if a.kind == "home"), D(0))

    # The home's tax differs, so balances do too; the home itself passes at market value.
    assert home_line(home) == home_line(home_r) > 0


@pytest.mark.parametrize("ratio", ["0", "-0.1", "1.51"])
def test_ratio_bounds_are_rejected(ratio: str) -> None:
    with pytest.raises(ValidationError):
        PropertyPlan.model_validate(_prop(assessed_ratio=ratio))
    with pytest.raises(ValidationError):
        HomePlan.model_validate(_home("1000", assessed_ratio=ratio))


@pytest.mark.parametrize("ratio", ["0.01", "1", "1.5"])
def test_ratio_bounds_are_accepted(ratio: str) -> None:
    assert PropertyPlan.model_validate(_prop(assessed_ratio=ratio)).assessed_ratio == D(ratio)
    assert HomePlan.model_validate(_home("1000", assessed_ratio=ratio)).assessed_ratio == D(ratio)


def test_defaults_are_one() -> None:
    assert PropertyPlan.model_validate(_prop()).assessed_ratio == 1
    assert HomePlan.model_validate(_home("1000")).assessed_ratio == 1


def test_v17_dict_migrates_to_v18_with_ratio_defaults() -> None:
    assert SCHEMA_VERSION >= 18
    v17 = copy.deepcopy(sample_scenario())
    v17["home"] = _home("400000.00")
    v17["properties"] = [_prop(), _prop(id="lot2", assessed_ratio="0.9")]
    v18 = upgrade_scenario(v17, 17)
    assert v18["home"]["assessed_ratio"] == "1"
    assert [p["assessed_ratio"] for p in v18["properties"]] == ["1", "0.9"]
    assert "assessed_ratio" not in v17["home"]  # the input is not modified
    assert Scenario.model_validate(v18).home is not None
    no_home = upgrade_scenario(copy.deepcopy(sample_scenario()), 17)
    assert no_home["home"] is None and not no_home.get("properties")
