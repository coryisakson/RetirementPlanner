"""A1, K1: PropertyPlan, Scenario.properties, and the sale and rental settings, schema 19.

Synthetic values only."""

from __future__ import annotations

import copy
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.projection import PropertyPlan, Scenario
from planner_engine.projection.models import HomePlan
from shared import SEEDS


def _prop(pid: str = "p1", **kw: Any) -> dict[str, Any]:
    return {"id": pid, "label": "Lot", "location_id": "us-id-mccall", "value": "400000", **kw}


def _scenario(**update: Any) -> dict[str, Any]:
    data = sample_scenario()
    data["locations"] = [SEEDS["us-id-mccall"].model_dump(mode="json")]
    data.update(copy.deepcopy(update))
    return data


def test_defaults_leave_old_behaviour() -> None:
    p = PropertyPlan.model_validate(_prop())
    assert p.purchase_basis is None and p.selling_cost_pct == Decimal("0.06")
    assert p.sale_proceeds_to is None
    assert p.monthly_rent == 0 and p.rent_growth is None and p.vacancy_pct == Decimal("0.05")
    assert p.rental_expenses_annual == 0 and p.depreciate is True and p.depreciable_basis is None
    h = HomePlan.model_validate({"value": "300000", "location_id": "us-id-mccall"})
    assert h.primary_residence is True and h.selling_cost_pct == Decimal("0.06")


@pytest.mark.parametrize(
    "kw", [{"selling_cost_pct": "0.21"}, {"selling_cost_pct": "-0.01"}, {"vacancy_pct": "1.1"}]
)
def test_ranges(kw: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        PropertyPlan.model_validate(_prop(**kw))


def test_sale_year_without_a_sink_account_is_allowed_proceeds_are_spent() -> None:
    data = _scenario(properties=[_prop(sold_year=2040)])
    data["accounts"] = [
        a for a in data["accounts"] if a["account"]["kind"] not in ("taxable", "cash")
    ]
    assert Scenario.model_validate(data).properties[0].sale_proceeds_to is None


def test_sale_proceeds_to_rejects_a_retirement_account() -> None:
    data = _scenario(properties=[_prop(sold_year=2040, sale_proceeds_to="ira")])
    data["accounts"].append(
        {
            "account": {
                "kind": "traditional_ira",
                "id": "ira",
                "owner": "taxpayer",
                "balance": "1",
            },
            "asset_mix": {"bonds": "1"},
        }
    )
    with pytest.raises(ValidationError, match="not a taxable or cash account"):
        Scenario.model_validate(data)


def test_sale_proceeds_to_must_be_a_taxable_or_cash_account() -> None:
    data = _scenario(properties=[_prop(sold_year=2040, sale_proceeds_to="nope")])
    with pytest.raises(ValidationError, match="sale_proceeds_to"):
        Scenario.model_validate(data)
    sink = next(a["account"]["id"] for a in data["accounts"] if a["account"]["kind"] == "taxable")
    data["properties"][0]["sale_proceeds_to"] = sink
    assert Scenario.model_validate(data).properties[0].sale_proceeds_to == sink


def test_v18_migrates_to_v19_with_defaults() -> None:
    assert SCHEMA_VERSION >= 19
    v18 = _scenario(properties=[_prop()])
    v18["home"] = {"value": "300000", "location_id": "us-id-mccall"}
    v19 = upgrade_scenario(v18, 18)
    assert v19["properties"][0]["monthly_rent"] == "0"
    assert v19["properties"][0]["selling_cost_pct"] == "0.06"
    assert v19["home"]["primary_residence"] is True
    assert "monthly_rent" not in v18["properties"][0]  # the input is not modified
    s = Scenario.model_validate(v19)
    assert s.properties[0].monthly_rent == 0 and s.home is not None


# --- PropertyPlan and Scenario.properties (A1) ----------------------------------------------------


def test_default_is_empty_and_sample_unchanged() -> None:
    s = Scenario.model_validate(sample_scenario())
    assert s.properties == ()
    assert "properties" in s.model_dump(mode="json")


def test_round_trips_through_dict_scenario() -> None:
    data = _scenario(properties=[_prop(growth="0.03", sold_year=2040, rented=True)])
    s = Scenario.model_validate(data)
    p = s.properties[0]
    assert isinstance(p, PropertyPlan)
    assert p.value == Decimal("400000.00") and p.growth == Decimal("0.03")
    assert p.sold_year == 2040 and p.rented is True
    again = Scenario.model_validate(s.model_dump(mode="json"))
    assert again.properties == s.properties


def test_defaults_growth_none_sold_none_not_rented() -> None:
    p = Scenario.model_validate(_scenario(properties=[_prop()])).properties[0]
    assert p.growth is None and p.sold_year is None and p.rented is False


def test_duplicate_ids_rejected() -> None:
    with pytest.raises(ValidationError, match="unique"):
        Scenario.model_validate(_scenario(properties=[_prop("a"), _prop("a")]))


def test_unknown_location_is_a_clear_error() -> None:
    with pytest.raises(ValidationError, match=r"properties\[p1\]: no location profile 'nowhere'"):
        Scenario.model_validate(_scenario(properties=[_prop(location_id="nowhere")]))


def test_old_json_upgrades_with_empty_properties() -> None:
    old = sample_scenario()
    old.pop("properties", None)
    up = upgrade_scenario(old, 12)
    assert up["properties"] == []
    assert Scenario.model_validate(up).properties == ()
