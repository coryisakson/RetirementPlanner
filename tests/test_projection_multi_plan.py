"""Two 401(k)s for one person: an old employer's plan (left at 56) and the current employer's.

The rule of 55, the still-working RMD exception and RMDs are per plan (IRC 72(t)(2)(A)(v) and
Pub. 575: separation from service "in or after the year you reached age 55" from the employer
maintaining that plan; Treas. Reg. 1.401(a)(9)-2: the still-working exception is per employer
plan; Pub. 575: each plan's RMD is figured and taken from that plan, no aggregation across plans).
The Roth share of deferrals is the plan's own `roth_percentage`.

Hand calculations use the 2026 rules: Uniform Lifetime Table 75 -> 24.6, 76 -> 23.7, 77 -> 22.9;
402(g) $24,500; rule-of-55 age 55; penalty-free age 59½. Returns and inflation are zero so every
balance change is a contribution or a withdrawal.
"""

from __future__ import annotations

from datetime import date
from decimal import ROUND_CEILING, Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import CashAccount, EmployerPlan
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    PersonPlan,
    ProjectionResult,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
ZERO_GROWTH = Assumptions(
    inflation=D(0), returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
)


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _withdrawn(res: ProjectionResult, year: int, account_id: str, purpose: str) -> Decimal:
    row = next(r for r in res.rows if r.year == year)
    return sum(
        (w.amount for w in row.withdrawals if w.account_id == account_id and w.purpose == purpose),
        D(0),
    )


# --- rule of 55: the old employer's plan only ----------------------------------------------------


def _early(old_separation: int) -> Scenario:
    """Born 1969-06-01: 55 in 2024, 56 in 2025, 57 in 2026 (under 59½). Still working at the
    current employer until 2030 (wages $60,000), spending $100,000: the gap comes from the plans.
    The current plan is listed first, so any preference for the old plan comes from the penalty
    test, not input order."""
    return Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1969, 6, 1), wages=D(60000), retirement_date=date(2030, 1, 1)
        ),
        accounts=(
            AccountPlan(
                account=EmployerPlan(
                    id="new-401k",
                    name="401(k) 1",
                    employer="Current Co",
                    pre_tax=D(300000),
                    roth_percentage=D("0.25"),
                ),
                asset_mix={"stocks": D(1)},
                contributions=ContributionPlan(employee_deferral=D(20000)),
                current_employer=True,
            ),
            AccountPlan(
                account=EmployerPlan(
                    id="old-401k",
                    name="401(k) 2",
                    employer="Old Co",
                    pre_tax=D(10000),
                    roth_contributions=D(5000),
                    roth_first_contribution_year=2015,
                    roth_percentage=D(1),
                    separation_year=old_separation,
                ),
                asset_mix={"stocks": D(1)},
                # Left this employer: the configured deferral must not be contributed.
                contributions=ContributionPlan(employee_deferral=D(10000)),
            ),
        ),
        spending=SpendingPlan(annual=D(100000)),
        assumptions=ZERO_GROWTH,
    )


def test_rule_of_55_applies_only_to_the_plan_left_at_55_or_later(rules: list[TaxRules]) -> None:
    res = project(_early(old_separation=2025), rules)  # left Old Co in the year turning 56
    row = res.rows[0]
    # Penalty-free old-plan pre-tax money is drawn first, all of it; the rest comes from the
    # current plan, which is still the current job: no rule of 55, the 10% applies.
    assert _withdrawn(res, 2026, "old-401k", "spending") >= D(10000)
    new_draw = _withdrawn(res, 2026, "new-401k", "spending")
    assert new_draw > 0
    assert {p.account_id for p in row.penalties} == {"new-401k"}
    (penalty,) = row.penalties
    assert penalty.kind == "early_distribution"
    assert penalty.base == new_draw and penalty.tax == (new_draw * D("0.10")).quantize(D("0.01"))
    assert row.additional_tax == penalty.tax.quantize(D(1))  # Form 5329 in whole dollars


def test_plan_left_before_the_year_turning_55_gets_no_rule_of_55(rules: list[TaxRules]) -> None:
    """Left Old Co in 2023, the year turning 54: neither plan is penalty-free, so the old plan
    loses its place ahead of the current one (input order: the current plan supplies it all) and
    every plan dollar drawn gets the 10%."""
    res = project(_early(old_separation=2023), rules)
    row = res.rows[0]
    assert _withdrawn(res, 2026, "old-401k", "spending") == 0
    new_draw = _withdrawn(res, 2026, "new-401k", "spending")
    assert sum((p.base for p in row.penalties), D(0)) == new_draw > 0


def test_roth_share_per_plan_and_no_deferrals_after_separation(rules: list[TaxRules]) -> None:
    """Current plan, 25% Roth: $20,000 deferral -> $5,000 designated Roth, $15,000 pre-tax (off
    W-2 wages). The old plan is 100% Roth but was left in 2025: nothing goes in."""
    res = project(_early(old_separation=2025), rules)
    row = res.rows[0]
    steps = {t.step: t for t in row.trace}
    new = steps["contribution_new-401k"].lines
    assert (new["roth"], new["pre_tax"], new["accepted"]) == (D(5000), D(15000), D(20000))
    assert "contribution_old-401k" not in steps
    assert row.contributions == D(20000)
    assert row.income.taxable_wages == D(60000) - D(15000)


# --- RMDs: still-working exception and the RMD per plan ------------------------------------------


def _rmd_owner() -> Scenario:
    """Born 1951-06-01: applicable age 73 (reached 2024), so 75 in 2026. Left Old Co in 2016;
    works at Current Co until 2028-01-01 (separation year 2028)."""
    return Scenario(
        start_year=2026,
        end_year=2028,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1951, 6, 1), wages=D(80000), retirement_date=date(2028, 1, 1)
        ),
        accounts=(
            AccountPlan(
                account=EmployerPlan(id="new-401k", employer="Current Co", pre_tax=D(474000)),
                asset_mix={"stocks": D(1)},
                current_employer=True,
            ),
            AccountPlan(
                account=EmployerPlan(
                    id="old-401k",
                    employer="Old Co",
                    pre_tax=D(246000),
                    roth_contributions=D(50000),  # designated Roth: no lifetime RMD
                    roth_first_contribution_year=2005,
                    separation_year=2016,
                ),
                asset_mix={"stocks": D(1)},
            ),
            AccountPlan(account=CashAccount(id="cash", balance=D(10000))),
        ),
        spending=SpendingPlan(annual=D(0)),
        assumptions=ZERO_GROWTH,
    )


def _up(x: Decimal) -> Decimal:
    return x.quantize(D("0.01"), rounding=ROUND_CEILING)


def test_each_plan_rmd_is_computed_and_taken_separately(rules: list[TaxRules]) -> None:
    res = project(_rmd_owner(), rules)
    by_year = {r.year: r for r in res.rows}
    # 2026 (75): old plan only, pre-tax 246,000 / 24.6 = 10,000 (the Roth 50,000 is exempt).
    # The current plan waits for its separation year (still-working exception, this plan only).
    old26 = D(10000)
    assert by_year[2026].rmds == {"old-401k": old26}
    # 2027 (76): (246,000 - 10,000) / 23.7
    old27 = _up(D(236000) / D("23.7"))
    assert by_year[2027].rmds == {"old-401k": old27}
    # 2028 (77): separated from Current Co; each plan from its own prior balance / 22.9.
    old28 = _up((D(236000) - old27) / D("22.9"))
    new28 = _up(D(474000) / D("22.9"))
    assert by_year[2028].rmds == {"old-401k": old28, "new-401k": new28}
    assert by_year[2028].rmd_required == old28 + new28
    # No aggregation across plans: each RMD comes out of its own plan.
    for year, rmds in ((2026, {"old-401k": old26}), (2028, {"old-401k": old28, "new-401k": new28})):
        for acct, amount in rmds.items():
            assert _withdrawn(res, year, acct, "rmd") == amount
    assert _withdrawn(res, 2026, "new-401k", "rmd") == 0
    groups = {t.step for t in by_year[2028].trace if t.step.startswith("rmd_group_")}
    assert groups == {"rmd_group_plan:old-401k", "rmd_group_plan:new-401k"}
    assert res.summary.first_rmd_year == 2026
