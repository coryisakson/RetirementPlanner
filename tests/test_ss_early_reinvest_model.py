"""The plan-level "claim at 62 and reinvest" switch (schema 16): model, migration, validation."""

from __future__ import annotations

from decimal import Decimal

import pytest
from pydantic import ValidationError

from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.projection import Scenario


def test_default_false_and_round_trip() -> None:
    assert Scenario.model_fields["ss_claim_early_reinvest"].default is False
    s = Scenario.model_validate(sample_scenario())
    assert s.ss_claim_early_reinvest is False
    on = Scenario.model_validate({**sample_scenario(), "ss_claim_early_reinvest": True})
    assert Scenario.model_validate(on.model_dump(mode="json")).ss_claim_early_reinvest is True


def test_migration_from_v15() -> None:
    data = sample_scenario()
    data.pop("ss_claim_early_reinvest", None)
    up = upgrade_scenario(data, 15)
    assert SCHEMA_VERSION >= 16  # later schemas keep the switch
    assert up["ss_claim_early_reinvest"] is False


def test_exclusive_with_never_claim() -> None:
    with pytest.raises(ValidationError, match="cannot both"):
        Scenario.model_validate(
            {
                **sample_scenario(),
                "ss_claim_early_reinvest": True,
                "never_claim_social_security": True,
            }
        )


def test_asset_mix_default_none_and_migration_from_v16() -> None:
    assert Scenario.model_fields["ss_reinvest_asset_mix"].default is None
    assert Scenario.model_validate(sample_scenario()).ss_reinvest_asset_mix is None
    data = sample_scenario()
    data.pop("ss_reinvest_asset_mix", None)
    up = upgrade_scenario(data, 16, target=17)  # the v16 -> v17 step itself
    assert SCHEMA_VERSION >= 17
    assert up["ss_reinvest_asset_mix"] is None


def test_asset_mix_round_trip_and_validation() -> None:
    mix = {"stocks": "0.6", "bonds": "0.4"}
    s = Scenario.model_validate({**sample_scenario(), "ss_reinvest_asset_mix": mix})
    assert s.ss_reinvest_asset_mix == {"stocks": Decimal("0.6"), "bonds": Decimal("0.4")}
    again = Scenario.model_validate(s.model_dump(mode="json"))
    assert again.ss_reinvest_asset_mix == s.ss_reinvest_asset_mix
    with pytest.raises(ValidationError):  # unknown class
        Scenario.model_validate({**sample_scenario(), "ss_reinvest_asset_mix": {"gold": "1"}})
    with pytest.raises(ValidationError, match="sum to 1"):
        Scenario.model_validate(
            {**sample_scenario(), "ss_reinvest_asset_mix": {"stocks": "0.5", "bonds": "0.4"}}
        )
