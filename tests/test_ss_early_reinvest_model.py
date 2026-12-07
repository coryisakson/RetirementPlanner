"""The plan-level "claim at 62 and reinvest" switch (schema 16): model, migration, validation."""

from __future__ import annotations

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
    assert SCHEMA_VERSION == 16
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
