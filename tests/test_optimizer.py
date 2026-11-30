"""Step 10 Roth-conversion optimizer: constraints hold in the projection (acceptance criterion 5),
never worse than the 9a fixed policies it can reach, deterministic, truncation, the fixed-schedule
policy reproducing a run, and the constraint check at threshold - 1 / = / + 1.

Boundary scenario (hand calculation): one person with no wages, pension or Social Security, an
IRA and a cash account earning 0%, spending paid from cash. The only income is the conversion,
so IRMAA MAGI (AGI + tax-exempt interest + excluded foreign income) equals the amount converted,
and ordinary taxable income is the amount less the standard deduction (plus the 65+ addition and
the senior deduction once 65).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from planner_engine.accounts import CashAccount, TaxableAccount, TraditionalIra
from planner_engine.optimize import OptimizerRequest, optimize_roth
from planner_engine.optimize.roth import lever_plans
from planner_engine.optimize.verify import breaches, mark_unavoidable, year_limits
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    RuleBook,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import SocialSecurityPlan
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus
from planner_engine.strategies.ceilings import irmaa_ceiling
from planner_engine.strategies.models import (
    ConversionLimits,
    RothConversionPlan,
    StrategyPlan,
)
from test_projection_properties import RULES

D = Decimal
ZERO_RETURNS = Assumptions(
    inflation=D("0.025"),
    returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)
TIER_1 = ConversionLimits(irmaa_tier=1)
NO_LIMITS = ConversionLimits()


def plain(born: date = date(1962, 3, 10), years: int = 6) -> Scenario:
    """The boundary scenario: conversion = the year's only income."""
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=born),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(900000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(2000000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(40000)),
        assumptions=ZERO_RETURNS,
    )


def retiree(
    ira: Decimal = Decimal(1500000),
    taxable: Decimal = Decimal(400000),
    pia: Decimal = Decimal(2800),
    born: date = date(1961, 8, 20),
    spending: Decimal = Decimal(70000),
    status: FilingStatus = FilingStatus.SINGLE,
    years: int = 10,
) -> Scenario:
    spouse = (
        PersonPlan(
            # Not 1959: that cohort's RMD age is still null in the rules (TODO(verify)).
            birth_date=date(1962, 2, 1),
            social_security=SocialSecurityPlan(pia_monthly=D(1500), claim_age_years=67),
        )
        if status is FilingStatus.MFJ
        else None
    )
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=status,
        taxpayer=PersonPlan(
            birth_date=born,
            social_security=SocialSecurityPlan(pia_monthly=pia, claim_age_years=67),
        ),
        spouse=spouse,
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(30000))),
            AccountPlan(
                account=TaxableAccount(id="tax", balance=taxable, cost_basis=taxable / 2),
                asset_mix={"stocks": D("0.6"), "bonds": D("0.4")},
            ),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=ira),
                asset_mix={"stocks": D("0.6"), "bonds": D("0.4")},
            ),
        ),
        spending=SpendingPlan(annual=spending),
    )


def _schedule(
    s: Scenario, amounts: dict[int, Decimal], limits: ConversionLimits = NO_LIMITS
) -> Scenario:
    plan = RothConversionPlan(kind="schedule", schedule=amounts, limits=limits)
    return s.model_copy(update={"strategy": StrategyPlan(roth_conversion=plan)})


# --- constraint checks at threshold - 1 / = / + 1 -------------------------------------------------


def test_irmaa_limit_boundary_minus_equal_plus() -> None:
    """Born 1962-03-10: Medicare from March 2027, so 2026 MAGI sets the 2028 premiums (lookback 2)
    and has an IRMAA tier-1 limit. A fixed 2026 conversion of limit - 1 and limit passes; limit +
    1 is a breach; and the step's "as much as the limits allow" converts exactly the limit."""
    s = plain()
    book = RuleBook(RULES, s.assumptions.inflation)
    limit = irmaa_ceiling(1, book.for_year(2028), FilingStatus.SINGLE).limit
    assert year_limits(s, TIER_1, book, 2026)["irmaa"][1] == limit
    for delta, expect in ((-1, False), (0, False), (1, True)):
        sc = _schedule(s, {2026: limit + delta})
        r = project_fixed(sc, RULES)
        assert r.rows[0].conversions == limit + delta
        assert r.rows[0].cliffs.magi["irmaa"] == limit + delta
        found = [b for b in breaches(sc, r, TIER_1, RULES) if b.year == 2026]
        assert bool(found) is expect, delta
    capped = _schedule(s, {}, TIER_1).model_copy(
        update={
            "strategy": StrategyPlan(
                roth_conversion=RothConversionPlan(
                    kind="schedule", fill={2026: "max"}, limits=TIER_1
                )
            )
        }
    )
    r = project_fixed(capped, RULES)
    assert r.rows[0].conversions == limit
    # A fixed amount over the limit is capped at the limit by the step (limits kept on apply).
    r = project_fixed(_schedule(s, {2026: limit + 5000}, TIER_1), RULES)
    assert r.rows[0].conversions == limit


def test_bracket_limit_boundary_minus_equal_plus() -> None:
    """2026, single, 64 (no 65+ addition, no senior deduction): standard deduction 16,100; top of
    the 12% bracket 50,400 (Rev. Proc. 2025-32). Ordinary taxable income = conversion - 16,100, so
    a conversion of 66,500 sits on the top; 66,501 is over."""
    s = plain()
    limits = ConversionLimits(bracket="bracket_12")
    book = RuleBook(RULES, s.assumptions.inflation)
    assert year_limits(s, limits, book, 2026)["bracket"][1] == D(50400)
    for amount, expect in ((D(66499), False), (D(66500), False), (D(66501), True)):
        sc = _schedule(s, {2026: amount})
        r = project_fixed(sc, RULES)
        assert r.rows[0].taxable_income == amount - D(16100)
        assert bool([b for b in breaches(sc, r, limits, RULES) if b.year == 2026]) is expect
    r = project_fixed(_schedule(s, {2026: D(90000)}, limits), RULES)
    assert r.rows[0].conversions == D(66500)


def test_max_per_year_boundary() -> None:
    """The cap is start-year dollars indexed at 2.5%: 40,000 in 2026, 41,000 in 2027."""
    s = plain()
    limits = ConversionLimits(max_per_year=D(40000))
    for amount, expect in ((D(40999), False), (D(41000), False), (D(41001), True)):
        sc = _schedule(s, {2027: amount})
        r = project_fixed(sc, RULES)
        assert bool([b for b in breaches(sc, r, limits, RULES) if b.year == 2027]) is expect
    r = project_fixed(_schedule(s, {2027: D(90000)}, limits), RULES)
    assert r.rows[1].conversions == D(41000)


def test_tax_from_taxable_only() -> None:
    """With the tax paid from taxable money only, no conversion year draws more from the IRA for
    spending than the same year without a conversion; with too little taxable money the
    conversion shrinks to what it can pay."""
    s = retiree(taxable=D(20000), years=3).model_copy(
        update={
            "accounts": (
                AccountPlan(account=CashAccount(id="cash", balance=D(20000))),
                AccountPlan(
                    account=TraditionalIra(id="ira", balance=D(1500000)), asset_mix={"bonds": D(1)}
                ),
            )
        }
    )
    free = _schedule(s, {2026: D(100000)})
    capped = _schedule(s, {2026: D(100000)}, ConversionLimits(tax_from_taxable=True))
    r_free, r_cap = project_fixed(free, RULES), project_fixed(capped, RULES)
    base = project_fixed(s, RULES)

    def ira_spending(r: object) -> Decimal:
        row = r.rows[0]  # type: ignore[attr-defined]
        return sum(
            (
                w.amount
                for w in row.withdrawals
                if w.account_id == "ira" and w.purpose == "spending"
            ),
            D(0),
        )

    assert r_free.rows[0].conversions == D(100000)
    assert ira_spending(r_free) > ira_spending(base)
    assert 0 < r_cap.rows[0].conversions < D(100000)
    assert ira_spending(r_cap) <= ira_spending(base)


# --- the fixed schedule reproduces a run ---------------------------------------------------------


def test_schedule_of_realized_amounts_reproduces_the_run() -> None:
    s = retiree()
    fill = s.model_copy(
        update={
            "strategy": StrategyPlan(
                roth_conversion=RothConversionPlan(kind="fill_to_bracket", ceiling="bracket_22")
            )
        }
    )
    r = project_fixed(fill, RULES)
    amounts = {row.year: row.conversions for row in r.rows if row.conversions > 0}
    assert amounts
    again = project_fixed(_schedule(s, amounts), RULES)
    assert again.summary.model_dump(exclude={"strategy"}) == r.summary.model_dump(
        exclude={"strategy"}
    )


# --- optimizer ------------------------------------------------------------------------------------


def _check_tier_1(s: Scenario, req: OptimizerRequest) -> None:
    res = optimize_roth(s, RULES, req)
    assert res.verified
    assert all(b.unavoidable for b in res.breaches)
    # Independent re-run of the plan to apply, read year by year.
    final = project_fixed(s.model_copy(update={"strategy": res.strategy}), RULES)
    assert final.summary == res.after
    reference = project_fixed(
        s.model_copy(
            update={
                "strategy": s.strategy.model_copy(update={"roth_conversion": RothConversionPlan()})
            }
        ),
        RULES,
    )
    ref = breaches(s, reference, TIER_1, RULES)
    found = mark_unavoidable(breaches(s, final, TIER_1, RULES), ref)
    assert all(b.unavoidable for b in found)
    if not ref:
        assert found == []
        # Every premium year read from this projection is at tier 0.
        for row in final.rows:
            ir = row.cliffs.irmaa
            if ir is not None and ir.magi_source == "projection":
                assert ir.tier == 0, row.year
    for row in final.rows:
        if row.conversions > 0:
            lim = year_limits(s, TIER_1, RuleBook(RULES, s.assumptions.inflation), row.year)
            if "irmaa" in lim:
                assert row.cliffs.magi["irmaa"] <= lim["irmaa"][1]


def test_irmaa_tier_1_on_a_sample_plan() -> None:
    _check_tier_1(retiree(), OptimizerRequest(limits=TIER_1, max_evaluations=60, max_passes=1))


@settings(max_examples=6, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(
    ira=st.sampled_from([D(400000), D(1200000), D(3000000)]),
    taxable=st.sampled_from([D(50000), D(600000)]),
    pia=st.sampled_from([D(1200), D(3500)]),
    born=st.sampled_from([date(1958, 5, 1), date(1961, 8, 20), date(1964, 1, 2)]),
    spending=st.sampled_from([D(50000), D(110000)]),
    status=st.sampled_from([FilingStatus.SINGLE, FilingStatus.MFJ]),
)
def test_irmaa_tier_1_never_breached_property(
    ira: Decimal,
    taxable: Decimal,
    pia: Decimal,
    born: date,
    spending: Decimal,
    status: FilingStatus,
) -> None:
    """Acceptance criterion 5 over varied plans: the optimizer's projection has no year over the
    IRMAA tier-1 MAGI except where the plan without conversions is over too."""
    s = retiree(ira, taxable, pia, born, spending, status, years=8)
    _check_tier_1(s, OptimizerRequest(limits=TIER_1, max_evaluations=35, max_passes=1))


def test_never_worse_than_the_9a_policies_it_can_reach() -> None:
    s = retiree(ira=D(2200000))
    req = OptimizerRequest(limits=TIER_1, max_evaluations=80, max_passes=1)
    res = optimize_roth(s, RULES, req)
    start, end = res.years[0], res.years[-1]
    reference = project_fixed(s, RULES)
    ref = breaches(s, reference, TIER_1, RULES)
    costs = []
    for _, plan in lever_plans(req, start, end):
        sc = s.model_copy(
            update={"strategy": s.strategy.model_copy(update={"roth_conversion": plan})}
        )
        r = project_fixed(sc, RULES)
        ok = all(b.unavoidable for b in mark_unavoidable(breaches(sc, r, TIER_1, RULES), ref))
        if ok and len(r.summary.shortfall_years) <= len(reference.summary.shortfall_years):
            costs.append(r.summary.score)
    assert costs
    assert res.after_objective <= min(costs)
    assert res.best_lever is not None and res.after_objective <= res.best_lever.objective
    assert res.after_objective <= res.no_conversions.objective


def test_deterministic() -> None:
    s = retiree()
    req = OptimizerRequest(limits=TIER_1, max_evaluations=40, max_passes=1)
    a, b = optimize_roth(s, RULES, req), optimize_roth(s, RULES, req)
    assert a.strategy == b.strategy
    assert [y.conversion for y in a.schedule] == [y.conversion for y in b.schedule]
    assert a.after_objective == b.after_objective and a.evaluations == b.evaluations


def test_truncation_flag() -> None:
    s = retiree()
    small = optimize_roth(s, RULES, OptimizerRequest(limits=TIER_1, max_evaluations=4))
    assert small.truncated and "budget" in (small.truncated_reason or "")
    assert small.verified  # the best feasible plan found so far, still checked
    stopped = optimize_roth(s, RULES, OptimizerRequest(limits=TIER_1), should_stop=lambda: True)
    assert stopped.truncated and stopped.truncated_reason == "runtime cap reached"
    full = optimize_roth(
        s, RULES, OptimizerRequest(limits=TIER_1, max_evaluations=2000, max_passes=1)
    )
    assert not full.truncated and full.truncated_reason is None


def test_ending_value_weight_one_never_lowers_after_tax_value() -> None:
    """w = 1 maximizes the after-tax ending balance: it is at least that of no conversions."""
    s = retiree(ira=D(2200000))
    res = optimize_roth(
        s,
        RULES,
        OptimizerRequest(limits=TIER_1, ending_value_weight=D(1), max_evaluations=40, max_passes=1),
    )
    assert res.after.after_tax_ending_balance >= res.no_conversions.after_tax_ending_balance
    assert not res.trade_off or res.after.score > res.before.score


def test_joint_search_claiming_ages() -> None:
    s = retiree(years=8)
    req = OptimizerRequest(
        limits=TIER_1,
        optimize_claiming=True,
        claim_ages=(62, 70),
        ending_value_weight=D(1),
        max_evaluations=40,
        max_passes=1,
    )
    res = optimize_roth(s, RULES, req)
    assert res.verified
    assert "claim ages 62/70" in res.search_space
    # The plan's own age (67) or one of the searched ages.
    assert res.claim_ages is None or set(res.claim_ages.values()) <= {62, 70}
    assert res.evaluations > 2 + len(req.levels)  # seeds ran for the other claim-age settings


def test_no_pretax_money_is_a_no_op() -> None:
    s = retiree().model_copy(
        update={"accounts": (AccountPlan(account=CashAccount(id="cash", balance=D(900000))),)}
    )
    res = optimize_roth(s, RULES, OptimizerRequest(limits=TIER_1))
    assert res.strategy.roth_conversion.kind == "none"
    assert "No pre-tax accounts" in res.reason


@pytest.mark.parametrize("weight", [D(0), D("0.5")])
def test_schedule_rows_show_the_math(weight: Decimal) -> None:
    res = optimize_roth(
        retiree(),
        RULES,
        OptimizerRequest(limits=TIER_1, ending_value_weight=weight, max_evaluations=20),
    )
    converted = [y for y in res.schedule if y.conversion > 0]
    for y in converted:
        assert y.trace and y.trace[0].step == "roth_conversion"
        assert y.trace[0].lines["converted"] == y.conversion
