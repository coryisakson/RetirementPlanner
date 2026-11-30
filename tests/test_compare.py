"""Step 10 scenario comparison: winners per metric and the weighted overall winner, three
scenarios with hand-set results (golden numbers worked out below), and the CSV rows.

Inputs (inflation 0, so real = nominal):
              tax (federal+local)  cliff costs  after-tax value  shortfall years
  A           100,000              0            1,000,000        0
  B            70,000              4,000        1,100,000        0
  C            60,000              3,000          900,000        2
Scaled 0 = best, 1 = worst:
  tax:        A (100-60)/40 = 1      B (70-60)/40 = 0.25   C 0
  cliff:      A 0                    B 4/4 = 1             C 3/4 = 0.75
  after-tax:  A 1 - (1.0-0.9)/0.2 = 0.5   B 1 - 1 = 0      C 1 - 0 = 1
  shortfall:  A 0                    B 0                   C 2/2 = 1
Default weights (1, 1, 1, net worth 0, 1): A 1.5, B 1.25, C 2.75 -> B wins.
Weights tax 3, others 0: A 3, B 0.75, C 0 -> C wins.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from planner_engine.projection import ProjectionResult
from planner_engine.projection.models import Assumptions, ComparisonWeights
from planner_engine.projection.run import project_fixed
from planner_engine.recommend.compare import compare_scenarios, comparison_rows
from test_optimizer import plain
from test_projection_properties import RULES

D = Decimal


@pytest.fixture(scope="module")
def results() -> list[tuple[str, ProjectionResult]]:
    s = plain(years=3).model_copy(update={"assumptions": Assumptions(inflation=D(0))})
    base = project_fixed(s, RULES)
    assert base.rows[-1].deflator == 1
    out = []
    for label, tax, cliff, value, short in (
        ("A", 100000, 0, 1000000, ()),
        ("B", 70000, 4000, 1100000, ()),
        ("C", 60000, 3000, 900000, (2027, 2028)),
    ):
        summary = base.summary.model_copy(
            update={
                "lifetime_us_and_local_tax": D(tax),
                "lifetime_cliff_costs": D(cliff),
                "after_tax_ending_balance": D(value),
                "ending_balance": D(value),
                "shortfall_years": short,
            }
        )
        out.append((label, base.model_copy(update={"summary": summary})))
    return out


def test_three_scenarios_golden(results: list[tuple[str, ProjectionResult]]) -> None:
    c = compare_scenarios(results, ComparisonWeights())
    assert c.columns == ("A", "B", "C")
    assert c.overall == (D("1.5000"), D("1.2500"), D("2.7500"))
    assert c.overall_winner == 1
    by = {m.key: m for m in c.metrics}
    assert by["lifetime_tax"].winners == (2,)
    assert by["lifetime_cliff_costs"].winners == (0,)
    assert by["after_tax_value_real"].winners == (1,)
    assert by["after_tax_value_real"].values == (D(1000000), D(1100000), D(900000))
    assert by["shortfall_years"].winners == (0, 1)  # a tie shares the win
    assert by["success_rate"].values == (None, None, None) and by["success_rate"].winners == ()
    assert c.reason.startswith("B has the lowest weighted score (1.2500)")


def test_weights_change_the_winner(results: list[tuple[str, ProjectionResult]]) -> None:
    w = ComparisonWeights(
        tax=D(3),
        cliff_costs=D(0),
        after_tax_value=D(0),
        ending_net_worth=D(0),
        shortfall_years=D(0),
    )
    c = compare_scenarios(results, w)
    assert c.overall == (D("3.0000"), D("0.7500"), D("0.0000"))
    assert c.overall_winner == 2


def test_all_weights_zero_has_no_overall_winner(
    results: list[tuple[str, ProjectionResult]],
) -> None:
    zero = ComparisonWeights(
        tax=D(0),
        cliff_costs=D(0),
        after_tax_value=D(0),
        ending_net_worth=D(0),
        shortfall_years=D(0),
    )
    assert compare_scenarios(results, zero).overall_winner is None


def test_needs_two(results: list[tuple[str, ProjectionResult]]) -> None:
    with pytest.raises(ValueError):
        compare_scenarios(results[:1], ComparisonWeights())


def test_csv_rows(results: list[tuple[str, ProjectionResult]]) -> None:
    rows = comparison_rows(compare_scenarios(results, ComparisonWeights()))
    assert rows[0] == ["metric", "unit", "better", "A", "B", "C", "winner"]
    assert all(len(r) == 7 for r in rows)
    tax = next(r for r in rows if r[0].startswith("Lifetime federal + local tax"))
    assert tax[1:] == ["usd", "lower", "100000", "70000", "60000", "C"]
    short = next(r for r in rows if r[0] == "Years of shortfall")
    assert short[-1] == "A; B"
    assert rows[-1] == [
        "Overall weighted score",
        "score",
        "lower",
        "1.5000",
        "1.2500",
        "2.7500",
        "B",
    ]
