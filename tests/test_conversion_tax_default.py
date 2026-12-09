"""Roth conversion tax defaults to the working-year leftover (schema 23)."""

from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.strategies.models import RothConversionPlan


def test_default_is_leftover() -> None:
    assert RothConversionPlan().tax_paid_from == "leftover"


def test_v22_plans_flip_to_leftover() -> None:
    data = {"strategy": {"roth_conversion": {"tax_paid_from": "withdrawals"}}}
    out = upgrade_scenario(data, 22)
    assert SCHEMA_VERSION >= 23
    assert out["strategy"]["roth_conversion"]["tax_paid_from"] == "leftover"
