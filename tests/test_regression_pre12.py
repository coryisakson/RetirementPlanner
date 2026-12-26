"""Regression: fixed-return plans reproduce every earlier result exactly after step 12.

`fixtures/pre12_sample.json` was written by `tests/regression_fixture.py` at commit 5728d87 (before
the step 12 engine changes) for the sample, the sample with conversions to 22%, the sample in
Stuttgart from 2031 and the sample with death years. A plan with the default spending strategy
("fixed") and market model ("fixed") must give the same numbers, row by row.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from planner_api.projection import verified_rules
from planner_engine.rules import TaxRules
from premium_off import premiums_excluded
from regression_fixture import fingerprints

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "fixtures" / "pre12_sample.json"


@pytest.fixture(scope="module")
def rules() -> tuple[TaxRules, ...]:
    return verified_rules(ROOT / "rules")


def test_fixed_plans_reproduce_pre_step_12_results(rules: tuple[TaxRules, ...]) -> None:
    expected = json.loads(FIXTURE.read_text())
    # The fixture was written before health premiums were charged to cash (schema 26): the old
    # numbers hold with the charge excluded (see test_regression_premiums for the new ones).
    with premiums_excluded():
        assert fingerprints(rules) == expected
