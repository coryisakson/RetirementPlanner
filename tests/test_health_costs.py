"""Health premiums charged to cash, and health costs by phase. SYNTHETIC households; every number
is a hand calculation written out here (2026 rules, 2025 poverty guidelines).

Hand calculations
-----------------
* ACA, single, age 50, pre-tax IRA only, benchmark and plan premium 8,000 a year, spending 20,000,
  no growth. The year's withdrawals are ordinary income = MAGI; the premium tax credit falls as
  they rise, so the withdrawal that pays the premium moves the premium: solved in the gross-up.
  Identity checked on the row: withdrawals = spending + federal tax + net ACA premium (+ the
  cents of surplus the gross-up leaves, reported as `surplus_spent`).
* Medicare (2026): standard Part B premium 202.90 a month (CMS fact sheet, rules/2026.yaml) x 12 =
  2,434.80 a person; no IRMAA tier on a missing lookback MAGI (assumed below the first tier).
* Phase costs: a premium entered for a phase is start-year dollars x the spending index
  (2.5% a year, so 1.025 in the second year).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import CashAccount, TraditionalIra
from planner_engine.cliffs.premiums import HealthCharge
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import (
    CoveragePeriod,
    HealthPlan,
    PersonHealthCosts,
    PhaseHealthCosts,
    ProjectionResult,
)
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus, load_rules_file

D = Decimal
ROOT = Path(__file__).resolve().parents[1]
RULES = [load_rules_file(ROOT / "rules" / "2026.yaml")]
ZERO_RETURNS = Assumptions(
    inflation=D("0.025"),
    returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)
PART_B_YEAR = D("202.90") * 12


def aca_plan(premium: int = 8000) -> HealthPlan:
    return HealthPlan(
        coverage=(
            CoveragePeriod(
                person="taxpayer",
                kind="aca",
                start_year=2026,
                end_year=2040,
                slcsp_annual=D(premium),
            ),
        )
    )


def retired(
    health: HealthPlan,
    *,
    born: date = date(1976, 4, 2),
    years: int = 1,
    ira: int = 1_000_000,
    spending: int = 20_000,
    medical: int = 0,
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=born),
        accounts=(
            AccountPlan(account=TraditionalIra(id="ira", balance=D(ira)), asset_mix={"cash": D(1)}),
        ),
        spending=SpendingPlan(annual=D(spending), medical_annual=D(medical)),
        assumptions=ZERO_RETURNS,
        health=health,
    )


def run(s: Scenario) -> ProjectionResult:
    return project_fixed(s, RULES)


def test_aca_premium_less_credit_is_charged_and_solved_with_the_withdrawals() -> None:
    row = run(retired(aca_plan())).rows[0]
    prem = row.health_premiums
    assert prem.aca_gross == 8000
    assert (
        prem.aca_net == prem.aca_gross - prem.aca_credit == prem.aca_gross - row.cliffs.aca_credit
    )
    # MAGI is about 24,000 (150% FPL of 15,650): a credit is due, so less than the full 8,000.
    assert 0 < prem.aca_credit < 8000
    # The withdrawals pay spending + tax + the net premium, solved at the final MAGI.
    assert row.withdrawals_total == pytest.approx(
        float(row.spending + row.federal_tax + prem.aca_net + row.surplus_spent), abs=0.01
    )
    assert row.shortfall == 0
    assert row.end_total == D(1_000_000) - row.withdrawals_total
    assert row.budget is not None
    assert any(t.step == "health_premiums" for t in row.trace)


def test_no_credit_below_the_lower_limit_means_the_full_premium() -> None:
    # Cash only: no income, MAGI 0 is under 100% FPL, so no credit and the whole 8,000 is paid.
    s = retired(aca_plan()).model_copy(
        update={"accounts": (AccountPlan(account=CashAccount(id="cash", balance=D(1_000_000))),)}
    )
    row = run(s).rows[0]
    assert row.health_premiums.aca_credit == 0
    assert row.health_premiums.aca_net == 8000
    assert row.end_total == D(1_000_000) - 20_000 - 8000


def test_medicare_part_b_is_charged_from_the_rules() -> None:
    s = retired(HealthPlan(), born=date(1960, 3, 15), years=1)
    row = run(s).rows[0]
    # Age 66: Medicare all year; Part B standard premium x 12; IRMAA lookback missing: tier 0.
    assert row.health_premiums.medicare_part_b == PART_B_YEAR
    assert row.health_premiums.irmaa == 0
    assert row.health_premiums.total == PART_B_YEAR
    assert row.budget is not None and row.budget.health_premiums == PART_B_YEAR


def test_part_d_adjustment_is_charged_with_irmaa() -> None:
    # Lookback MAGI (2024) of 120,000 is IRMAA tier 1 single (> 109,000): Part B +81.20 a month and
    # Part D +14.50 a month with Part D, x 12 months (rules/2026.yaml).
    plan = HealthPlan(prior_magi={2024: D(120_000), 2025: D(120_000)})
    row = run(retired(plan, born=date(1960, 3, 15))).rows[0]
    assert row.health_premiums.irmaa == (D("81.20") + D("14.50")) * 12
    assert row.health_premiums.total == PART_B_YEAR + (D("81.20") + D("14.50")) * 12


def test_entered_premium_and_out_of_pocket_by_phase_are_indexed() -> None:
    costs = PersonHealthCosts(
        person="taxpayer",
        before_65=PhaseHealthCosts(premium_annual=D(3000), out_of_pocket_annual=D(1000)),
    )
    s = retired(HealthPlan(costs=(costs,)), years=2)
    r1, r2 = run(s).rows
    assert r1.health_premiums.extra == 3000 and r1.out_of_pocket == 1000
    assert r2.health_premiums.extra == D("3075.00") and r2.out_of_pocket == D("1025.00")
    # They are part of spending, and the budget lines reconcile with it.
    assert r1.spending == 20_000 + 3000 + 1000
    b = r1.budget
    assert b is not None
    assert b.living + b.one_off + b.health_premiums + b.out_of_pocket + b.housing == r1.spending


def test_blank_entries_are_zero_and_listed_as_not_entered() -> None:
    row = run(retired(HealthPlan())).rows[0]
    assert row.health_premiums.extra == 0 and row.out_of_pocket == 0
    assert "taxpayer before_65 premium" in row.health_not_entered
    assert "taxpayer before_65 out-of-pocket" in row.health_not_entered


def test_medical_annual_is_the_fallback_and_never_added_to_phase_entries() -> None:
    plain = run(retired(HealthPlan(), medical=2000)).rows[0]
    assert plain.out_of_pocket == 2000
    costs = PersonHealthCosts(
        person="taxpayer", before_65=PhaseHealthCosts(out_of_pocket_annual=D(500))
    )
    both = run(retired(HealthPlan(costs=(costs,)), medical=2000)).rows[0]
    assert both.out_of_pocket == 500  # the entry replaces the household figure: no double count
    assert both.spending == 20_000 + 500


def test_working_premium_is_the_employee_share_on_employer_coverage_only() -> None:
    costs = PersonHealthCosts(person="taxpayer", working=PhaseHealthCosts(premium_annual=D(2400)))
    s = Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1976, 4, 2), wages=D(80_000)),
        accounts=(AccountPlan(account=CashAccount(id="cash", balance=D(10_000))),),
        spending=SpendingPlan(annual=D(30_000)),
        assumptions=ZERO_RETURNS,
        health=HealthPlan(costs=(costs,)),
    )
    row = run(s).rows[0]
    assert row.health_premiums.employer == 2400
    assert row.spending == 30_000 + 2400


def test_budget_total_reconciles_with_the_row() -> None:
    row = run(retired(aca_plan(), medical=1000)).rows[0]
    b = row.budget
    assert b is not None
    assert (
        b.spending_lines
        == b.living
        + b.one_off
        + b.inheritance_tax
        + b.health_premiums
        + b.out_of_pocket
        + b.housing
        + b.local_costs
    )
    assert b.income_taxes == row.federal_tax
    assert b.total == b.spending_lines + b.income_taxes
    assert b.total == row.spending + row.health_premiums.total + row.federal_tax


def test_lifetime_totals_in_the_summary() -> None:
    res = run(retired(aca_plan(), years=3, medical=500))
    assert res.summary.lifetime_health_premiums == sum(
        (r.health_premiums.total for r in res.rows), D(0)
    )
    assert res.summary.lifetime_out_of_pocket == sum((r.out_of_pocket for r in res.rows), D(0))
    assert res.summary.lifetime_premiums_by_kind["aca_net"] > 0


def test_old_values_hold_when_the_premium_is_excluded(monkeypatch: pytest.MonkeyPatch) -> None:
    """With the charge switched off the projection is the one before premiums were charged: the
    ending balance equals start - spending - tax only, so the difference is exactly the premium."""
    s = retired(HealthPlan(), born=date(1960, 3, 15), years=1)
    with_premium = run(s).rows[0]
    monkeypatch.setattr("planner_engine.step.health_charge", lambda c: (HealthCharge(), None))
    without = run(s).rows[0]
    assert without.health_premiums.total == 0
    assert without.end_total == D(1_000_000) - without.withdrawals_total
    assert (
        without.withdrawals_total == without.spending + without.federal_tax + without.surplus_spent
    )
    # The premium raises withdrawals by itself plus the tax on it (all pre-tax money here).
    assert with_premium.end_total < without.end_total
    assert with_premium.withdrawals_total - without.withdrawals_total >= PART_B_YEAR
