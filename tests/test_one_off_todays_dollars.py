"""One-time costs in today's dollars (input-screens D3): a per-item flag, off for items already
saved (nominal dollars of their year, as before) and on for items added from now on."""

from __future__ import annotations

import copy
from decimal import Decimal
from typing import Any

from planner_api.projection import compute_projection
from planner_api.sample import sample_scenario
from planner_engine.projection import OneOffSpending, Scenario


def _plan(item: dict[str, Any] | None) -> Scenario:
    s = copy.deepcopy(sample_scenario())
    s["spending"]["one_off"] = [] if item is None else [item]
    return Scenario.model_validate(s)


def _one_off(plan: Scenario, year: int) -> Decimal:
    row = next(r for r in compute_projection(plan).rows if r.year == year)
    return row.one_off_spending


def test_saved_items_stay_nominal() -> None:
    year = Scenario.model_validate(sample_scenario()).start_year + 5
    saved = {"year": year, "amount": "10000.00", "label": ""}
    assert OneOffSpending.model_validate(saved).todays_dollars is False
    assert _one_off(_plan(saved), year) == Decimal("10000.00")
    # An item saved without the key and one with the flag explicitly off project identically.
    explicit = {**saved, "todays_dollars": False}
    assert compute_projection(_plan(saved)).rows == compute_projection(_plan(explicit)).rows
    # Stored shape of a saved item is unchanged: no new key until the flag is on.
    assert OneOffSpending.model_validate(saved).model_dump(mode="json") == saved


def test_todays_dollars_item_is_indexed_by_inflation() -> None:
    base = Scenario.model_validate(sample_scenario())
    year = base.start_year + 5
    item = {"year": year, "amount": "10000.00", "label": "", "todays_dollars": True}
    plan = _plan(item)
    expected = Decimal("10000.00") * (Decimal(1) + plan.assumptions.inflation) ** 5
    got = _one_off(plan, year)
    assert abs(got - expected) <= Decimal("0.01")
    assert got > Decimal("10000.00")


def test_todays_dollars_in_the_start_year_is_unchanged() -> None:
    base = Scenario.model_validate(sample_scenario())
    item = {"year": base.start_year, "amount": "10000.00", "label": "", "todays_dollars": True}
    assert _one_off(_plan(item), base.start_year) == Decimal("10000.00")
