"""Regression for schema 26 (health premiums charged to cash).

`fixtures/premiums26_sample.json` was written by `tests/regression_fixture.py` after the premium
charge, for the same four sample variants as `pre12_sample.json`. Two facts hold the change to
what the charge explains:

* the older fixtures (`pre11`, `pre12`) still reproduce exactly with the charge excluded
  (`test_regression_pre12`, `test_survivor_years`), so no other behaviour moved;
* with the charge on, every year before the first computed premium is identical to the year
  without it, and from then on the only difference is money the premiums took.
"""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest

from planner_api.projection import verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario, project
from planner_engine.rules import TaxRules
from premium_off import premiums_excluded
from regression_fixture import fingerprints

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "fixtures" / "premiums26_sample.json"


@pytest.fixture(scope="module")
def rules() -> tuple[TaxRules, ...]:
    return verified_rules(ROOT / "rules")


def test_fixed_plans_reproduce_the_schema_26_numbers(rules: tuple[TaxRules, ...]) -> None:
    assert fingerprints(rules) == json.loads(FIXTURE.read_text())


def test_only_the_premiums_move_the_sample(rules: tuple[TaxRules, ...]) -> None:
    scenario = Scenario.model_validate(sample_scenario())
    new = project(scenario, rules)
    with premiums_excluded():
        old = project(scenario, rules)
    first = next(r.year for r in new.rows if r.health_premiums.computed > 0)
    assert first == 2031  # the sample's first ACA year
    for a, b in zip(new.rows, old.rows, strict=True):
        if a.year < first:
            assert a == b.model_copy(update={"trace": a.trace}), a.year  # identical before
        else:
            break
    assert new.summary.lifetime_health_premiums == sum(
        (r.health_premiums.total for r in new.rows), Decimal(0)
    )
    assert new.summary.ending_balance < old.summary.ending_balance
    assert old.summary.lifetime_health_premiums == 0
