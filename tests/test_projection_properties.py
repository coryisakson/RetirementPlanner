"""Property tests for the multi-year projection (hypothesis).

- No account balance ever goes negative.
- A year is flagged as a shortfall exactly when its shortfall is positive, and then every
  account the baseline policy may use is empty at year end (before growth there is nothing left).
- The same inputs give the same result.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

from hypothesis import HealthCheck, event, given, settings
from hypothesis import strategies as st

from planner_engine.accounts import CashAccount, EmployerPlan, RothIra, TaxableAccount
from planner_engine.accounts import TraditionalIra as Ira
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SocialSecurityPlan,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, load_rules_file

RULES = [load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")]
D = Decimal

money = st.integers(min_value=0, max_value=200_000_000).map(lambda c: D(c) / 100)
small = st.integers(min_value=0, max_value=3_000_000).map(lambda c: D(c) / 100)
balance = small | money  # small balances make shortfalls common
rate = st.decimals(min_value=D("-0.3"), max_value=D("0.2"), places=3)
births = st.dates(min_value=date(1945, 1, 2), max_value=date(1990, 12, 31)).filter(
    lambda d: d.year != 1959  # the null RMD cohort blocks runs (tested separately)
)


@st.composite
def scenarios(draw: st.DrawFn) -> Scenario:
    start = draw(st.integers(min_value=2026, max_value=2030))
    born = draw(births)
    wages = draw(st.sampled_from([D(0), D(80000), D(200000)]))
    retire = date(start + draw(st.integers(min_value=0, max_value=3)), 7, 1) if wages else None
    ss = draw(
        st.none()
        | st.builds(
            SocialSecurityPlan,
            pia_monthly=st.integers(min_value=500, max_value=4000).map(D),
            claim_age_years=st.integers(min_value=62, max_value=70),
        )
    )
    contrib = draw(balance)
    roth_earn = D(draw(st.integers(min_value=-int(contrib * 100), max_value=50_000_000))) / 100
    return Scenario(
        start_year=start,
        end_year=start + draw(st.integers(min_value=0, max_value=5)),
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=born, wages=wages, retirement_date=retire, social_security=ss
        ),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=draw(balance))),
            AccountPlan(
                account=TaxableAccount(
                    id="tax",
                    balance=(b := draw(balance)),
                    cost_basis=(b * draw(st.sampled_from([D(0), D("0.5"), D(1)]))).quantize(
                        D("0.01")
                    ),
                ),
                asset_mix={"stocks": D("0.7"), "bonds": D("0.3")},
            ),
            AccountPlan(account=Ira(id="ira", balance=draw(balance)), asset_mix={"bonds": D(1)}),
            AccountPlan(
                account=EmployerPlan(id="k", pre_tax=draw(balance)),
                asset_mix={"stocks": D(1)},
                current_employer=bool(wages),
            ),
            AccountPlan(
                account=RothIra(
                    id="roth",
                    contributions=contrib,
                    earnings=roth_earn,
                    first_contribution_year=2015,
                ),
                asset_mix={"stocks": D(1)},
            ),
        ),
        spending=SpendingPlan(annual=draw(money)),
        assumptions=Assumptions(
            inflation=draw(st.decimals(min_value=D(0), max_value=D("0.06"), places=3)),
            returns={
                "stocks": draw(rate),
                "bonds": draw(rate),
                "cash": D("0.01"),
                "real_estate": D(0),
            },
        ),
    )


@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(scenarios())
def test_balances_never_negative_and_shortfall_flagged(scenario: Scenario) -> None:
    res = project(scenario, RULES)
    for r in res.rows:
        assert all(v >= 0 for v in r.end_balances.values()), r.year
        assert r.shortfall_flag == (r.shortfall > 0)
        assert r.shortfall == 0 or r.surplus == 0
        if r.shortfall_flag:
            event("shortfall")
            # nothing left to draw: every account the policy uses ended the year empty
            assert all(v == 0 for v in r.end_balances.values()), r.end_balances
    assert res.summary.shortfall_years == tuple(r.year for r in res.rows if r.shortfall_flag)


@settings(max_examples=15, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(scenarios())
def test_projection_is_deterministic(scenario: Scenario) -> None:
    assert project(scenario, RULES) == project(scenario, RULES)
