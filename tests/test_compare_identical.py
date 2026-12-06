"""Identical configurations on both sides of a comparison give zero change in every headline.

Audit (B6): `analyze_levers` projects the resolved baseline and each candidate from
`base_scenario.model_copy(update=...)`, so a candidate differs from the baseline only in the lever
under test and both use the same verified rules. This pins that the engine is deterministic and
the change arithmetic is neutral: the same scenario, even after a JSON round trip, gives
`net_to_heirs_change == 0` and zero in the other headline numbers.
"""

from __future__ import annotations

from decimal import Decimal

from planner_api.projection import rules_dir, verified_rules
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import ComparisonWeights
from planner_engine.recommend.compare import compare_scenarios
from test_api_inheritance import with_deaths

D = Decimal


def test_identical_configs_give_zero_heirs_change_and_zero_everywhere() -> None:
    rules = verified_rules(rules_dir())
    a = Scenario.model_validate(with_deaths())
    b = Scenario.model_validate(a.model_dump(mode="json"))  # the saved-and-reloaded copy
    assert a == b
    sa, sb = project(a, rules).summary, project(b, rules).summary
    assert sa.net_to_heirs is not None and sb.net_to_heirs is not None
    assert sb.net_to_heirs - sa.net_to_heirs == 0
    assert sb.tax_on_heirs is not None and sa.tax_on_heirs is not None
    assert sb.tax_on_heirs - sa.tax_on_heirs == 0
    assert sb.score - sa.score == 0
    assert sb.lifetime_federal_tax - sa.lifetime_federal_tax == 0
    assert sb.lifetime_cliff_costs - sa.lifetime_cliff_costs == 0
    assert sb.after_tax_ending_balance - sa.after_tax_ending_balance == 0
    assert sb.ending_balance - sa.ending_balance == 0
    assert sb.shortfall_years == sa.shortfall_years


def test_compare_scenarios_with_identical_sides_has_equal_values_and_no_winner_margin() -> None:
    rules = verified_rules(rules_dir())
    s = Scenario.model_validate(with_deaths())
    ra, rb = project(s, rules), project(s, rules)
    c = compare_scenarios([("A", ra), ("B", rb)], ComparisonWeights())
    for m in c.metrics:
        assert m.values[0] == m.values[1], m.key
