"""E1: Scenario.domicile_state_id and schema 14 (synthetic values only)."""

from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario

SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}


def _scenario(*ids: str, **update: Any) -> dict[str, Any]:
    data = sample_scenario()
    data["locations"] = [SEEDS[i].model_dump(mode="json") for i in ids]
    data.update(copy.deepcopy(update))
    return data


def test_schema_version_is_at_least_14() -> None:
    # Schema 14 added domicile_state_id; later versions (15: never_claim_social_security) keep it.
    assert SCHEMA_VERSION >= 14


def test_default_none_and_sample_unchanged() -> None:
    s = Scenario.model_validate(sample_scenario())
    assert s.domicile_state_id is None
    assert s.model_dump(mode="json")["domicile_state_id"] is None


def test_round_trip() -> None:
    s = Scenario.model_validate(_scenario("us-id-mccall", domicile_state_id="us-id-mccall"))
    assert s.domicile_state_id == "us-id-mccall"
    again = Scenario.model_validate(s.model_dump(mode="json"))
    assert again.domicile_state_id == "us-id-mccall"


def test_unknown_id_rejected() -> None:
    with pytest.raises(ValidationError, match="domicile_state_id: no location profile 'nowhere'"):
        Scenario.model_validate(_scenario("us-id-mccall", domicile_state_id="nowhere"))


def test_non_us_profile_rejected() -> None:
    foreign = next(p.id for p in SEEDS.values() if not p.us_resident)
    with pytest.raises(ValidationError, match="must be a US-resident profile"):
        Scenario.model_validate(_scenario(foreign, domicile_state_id=foreign))


def test_v13_dict_migrates_with_none() -> None:
    old = sample_scenario()
    old.pop("domicile_state_id", None)
    up = upgrade_scenario(old, 13)
    assert up["domicile_state_id"] is None
    assert Scenario.model_validate(up).domicile_state_id is None
