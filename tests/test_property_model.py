"""A1: PropertyPlan and Scenario.properties (synthetic values only)."""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import PropertyPlan, Scenario

SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}


def _scenario(**update: Any) -> dict[str, Any]:
    data = sample_scenario()
    data["locations"] = [SEEDS["us-id-mccall"].model_dump(mode="json")]
    data.update(copy.deepcopy(update))
    return data


def _prop(pid: str = "p1", **kw: Any) -> dict[str, Any]:
    return {
        "id": pid,
        "label": "Lake lot",
        "location_id": "us-id-mccall",
        "value": "400000.00",
        **kw,
    }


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
    up = upgrade_scenario(old, SCHEMA_VERSION - 1)
    assert up["properties"] == []
    assert Scenario.model_validate(up).properties == ()
