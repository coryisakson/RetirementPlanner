"""UX I-S8: the pension is a new input on the Income tab. A saved plan without one gives the same
result whatever the UI adds or leaves out, and a plan with one changes only by that pension.

The sample has no pension. The UI writes `pension: null` when a pension is removed, and
`first_contribution_year` / `cost_basis` only on new accounts, so saved plans are not touched.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

from planner_api.sample import sample_scenario
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.rules import load_rules_file

ROOT = Path(__file__).resolve().parents[1]


def _run(data: dict[str, Any]) -> ProjectionResult:
    rules = [load_rules_file(p) for p in sorted((ROOT / "rules").glob("20*.yaml"))]
    return project(Scenario.model_validate(data), rules)


def test_saved_plan_without_a_pension_is_identical_with_pension_null() -> None:
    saved = sample_scenario()
    assert saved["taxpayer"].get("pension") is None
    removed = copy.deepcopy(saved)
    removed["taxpayer"]["pension"] = None  # what the UI sends after Add then Remove
    assert _run(saved).rows == _run(removed).rows


def test_a_pension_adds_income_from_its_start_year_only() -> None:
    base = sample_scenario()
    with_pension = copy.deepcopy(base)
    start = base["start_year"] + 2
    with_pension["taxpayer"]["pension"] = {
        "annual": "24000",
        "start_year": start,
        "indexed": False,
    }
    a, b = _run(base), _run(with_pension)
    for ra, rb in zip(a.rows, b.rows, strict=False):
        if rb.year < start:
            assert ra.income == rb.income, rb.year
        else:
            assert rb.income.pension - ra.income.pension == Decimal(24000), rb.year
