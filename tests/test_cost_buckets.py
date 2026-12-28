"""Major-costs review slice S9 (D1, D2, D3): the budget lines the five cost buckets are built
from, summed over the projection, and carried on compare, lever and timeline rows.

Additive only: every figure here is a split or a sum of numbers each row already has, so no
projected value changes. The checks are identities, worked out from the row's own fields:

- D1  property_tax + wealth_tax + health_abroad = local_costs   (asset taxes + health abroad)
      wealth_tax = asset_taxes["financial_assets"] (IVAFE-type tax on accounts)
      escrow = housing - mortgage payments - payoff; escrow_property_tax <= escrow
- D2  lifetime_budget.<line> = sum over rows of budget.<line>; the real version sums each
      year's line in start-year dollars (line / deflator, rounded to the cent per year)
- D3  compare rows "Living" ... "Other" and lever / timeline rows carry the same lifetime sums

Cases: the sample (no home, no mortgage); a McCall home with an escrow mortgage and another
property, moving to Sulmona in 2035 (IVIE, IVAFE and Italian health cost abroad)."""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.accounts.money import cents
from planner_engine.locations import load_location_dir
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.projection.models import BudgetYear, ComparisonWeights, cost_buckets
from planner_engine.recommend.compare import compare_scenarios
from planner_engine.recommend.levers import analyze_levers
from planner_engine.recommend.timelines import TimelineCandidate, compare_timelines

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
LINES = tuple(BudgetYear.model_fields)
D1 = ("property_tax", "wealth_tax", "health_abroad", "escrow", "escrow_property_tax")


def scenario(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


HOMES = {
    "home": {"value": "500000.00", "location_id": "us-id-mccall"},
    "mortgage": {
        "balance": "30000.00",
        "annual_rate": "0.06",
        "monthly_payment": "1330.00",
        "remaining_months": 24,
        "escrow_annual": "7200.00",
        "escrow_property_tax": "4800.00",
    },
    "properties": [
        {
            "id": "lot",
            "label": "Synthetic lot",
            "location_id": "us-id-mccall",
            "value": "200000.00",
            "growth": "0",
        }
    ],
    "location_timeline": [
        {"location_id": "us-id-mccall", "start_year": 2026},
        {"location_id": "it-sulmona", "start_year": 2035},
    ],
}


@pytest.fixture(scope="module")
def sample() -> ProjectionResult:
    return project(scenario(), RULES)


@pytest.fixture(scope="module")
def homes() -> ProjectionResult:
    return project(scenario(**HOMES), RULES)


def test_d1_local_costs_split_into_property_wealth_and_health_abroad(
    sample: ProjectionResult, homes: ProjectionResult
) -> None:
    for r in (sample, homes):
        for row in r.rows:
            b = row.budget
            assert b is not None
            assert b.property_tax is not None and b.wealth_tax is not None
            assert b.health_abroad == row.local_health_cost
            assert b.property_tax + b.wealth_tax + b.health_abroad == b.local_costs, row.year
            assets = row.local.asset_taxes if row.local is not None else {}
            assert b.wealth_tax == assets.get("financial_assets", D(0))
    # The case has each kind: home and lot tax in McCall, IVIE/IVAFE and health in Sulmona.
    by = {x.year: x.budget for x in homes.rows}
    assert by[2026] is not None and by[2026].property_tax > 0 and by[2026].wealth_tax == 0
    assert by[2036] is not None and by[2036].wealth_tax > 0 and by[2036].health_abroad > 0
    assert by[2036].property_tax > 0


def test_d1_escrow_is_the_housing_line_less_mortgage_payments(homes: ProjectionResult) -> None:
    seen_after_payoff = False
    for row in homes.rows:
        b = row.budget
        assert b is not None and b.escrow is not None and b.escrow_property_tax is not None
        paid = row.mortgage.payments + row.mortgage.payoff if row.mortgage is not None else D(0)
        assert b.escrow == b.housing - paid, row.year
        assert 0 < b.escrow_property_tax <= b.escrow
        seen_after_payoff |= paid == 0
    first = homes.rows[0].budget
    assert first is not None and (first.escrow, first.escrow_property_tax) == (D(7200), D(4800))
    assert seen_after_payoff  # the escrow keeps being charged after the last payment


def test_d1_no_mortgage_no_escrow(sample: ProjectionResult) -> None:
    for row in sample.rows:
        assert row.budget is not None
        assert row.budget.escrow == 0 and row.budget.escrow_property_tax == 0


def test_d2_lifetime_budget_sums_every_line(
    sample: ProjectionResult, homes: ProjectionResult
) -> None:
    for r in (sample, homes):
        nominal, real = r.summary.lifetime_budget, r.summary.lifetime_budget_real
        assert nominal is not None and real is not None
        for line in LINES:
            rows = [(getattr(x.budget, line), x.deflator) for x in r.rows if x.budget is not None]
            assert getattr(nominal, line) == sum((v for v, _ in rows), D(0)), line
            assert getattr(real, line) == sum((cents(v / d) for v, d in rows), D(0)), line
        assert nominal.total == sum((x.budget.total for x in r.rows if x.budget), D(0))


def test_buckets_add_up_to_the_total(sample: ProjectionResult, homes: ProjectionResult) -> None:
    """The five buckets of major-costs §6.1 from one BudgetYear (a year or a lifetime sum)."""
    for r in (sample, homes):
        lifetime = r.summary.lifetime_budget
        assert lifetime is not None
        for b in (*(x.budget for x in r.rows), lifetime):
            assert b is not None
            k = cost_buckets(b)
            assert tuple(k) == ("living", "health_care", "housing", "taxes", "other")
            assert sum(k.values(), D(0)) == b.total
            assert k["housing"] == b.housing + b.property_tax
            assert k["taxes"] == b.income_taxes + b.wealth_tax


def test_old_budget_without_the_new_lines_has_no_buckets() -> None:
    """A budget stored before S9 has no split: no buckets rather than wrong ones."""
    old = BudgetYear(
        living=D(1),
        one_off=D(0),
        inheritance_tax=D(0),
        health_premiums=D(0),
        out_of_pocket=D(0),
        housing=D(0),
        local_costs=D(5),
        spending_lines=D(6),
        income_taxes=D(0),
        total=D(6),
    )
    assert old.property_tax is None and cost_buckets(old) is None


def test_d3_compare_rows_carry_the_buckets_without_changing_the_winner(
    sample: ProjectionResult, homes: ProjectionResult
) -> None:
    c = compare_scenarios([("Sample", sample), ("Homes", homes)], ComparisonWeights())
    by = {m.key: m for m in c.metrics}
    keys = [m.key for m in c.metrics]
    buckets = [
        "lifetime_costs",
        "lifetime_living",
        "lifetime_health_care",
        "lifetime_housing",
        "lifetime_taxes",
        "lifetime_other",
    ]
    assert keys[: len(buckets)] == buckets
    assert by["lifetime_living"].label == "  Living"
    for k in buckets:
        assert by[k].better is None and by[k].winners == () and by[k].weight_key is None
    for i, r in enumerate((sample, homes)):
        lb = r.summary.lifetime_budget
        assert lb is not None
        assert by["lifetime_costs"].values[i] == lb.total
        assert by["lifetime_housing"].values[i] == lb.housing + lb.property_tax

    # The weighted score reads only weighted rows: the same as without the bucket rows.
    def without(r: ProjectionResult) -> ProjectionResult:
        summary = r.summary.model_copy(update={"lifetime_budget": None})
        return r.model_copy(update={"summary": summary})

    stripped = [("Sample", without(sample)), ("Homes", without(homes))]
    before = compare_scenarios(stripped, ComparisonWeights())
    assert (before.overall, before.overall_winner) == (c.overall, c.overall_winner)
    assert {m.key: m.values for m in before.metrics}["lifetime_costs"] == (None, None)


def test_d3_timeline_rows_carry_the_lifetime_budget() -> None:
    s = scenario(**HOMES)
    t = compare_timelines(s, RULES, [TimelineCandidate(label="Plan", timeline=s.location_timeline)])
    row = t.rows[0]
    assert row.ran and row.lifetime_budget == project(s, RULES).summary.lifetime_budget


def test_d3_lever_rows_carry_the_lifetime_budget() -> None:
    s = scenario(end_year=2030)
    a = analyze_levers(s, RULES)
    assert a.baseline_budget == project(s, RULES).summary.lifetime_budget
    ran = [r for r in a.rows if r.ran]
    assert ran and all(r.lifetime_budget is not None for r in ran)
    assert all(r.lifetime_us_and_local_tax is not None for r in ran)
    assert all(r.lifetime_budget is None for r in a.rows if not r.ran)
