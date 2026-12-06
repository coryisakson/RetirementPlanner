"""`cap_fill` withdrawals: fund spending while ACA MAGI stays at or under a share of the poverty
line (less a buffer), cash first, then taxable and pre-tax money up to the cap's room, then Roth.

Hand calculation (2026 rules, 2025 guidelines, household of 1: FPL $15,650): single, 62, on a
marketplace plan in 2026, cash and accounts earning 0%, spending $80,000, wages none.
  400% x 15,650 = 62,600;  250% x 15,650 = 39,125;  less a $5,000 buffer: 57,600 and 34,125.
With only cash 5,000, a traditional IRA and a Roth IRA of contributions (free at 62), the
baseline order draws the IRA for ~75,000 (MAGI far over 62,600); cap_fill stops the IRA draw where
MAGI reaches the cap and takes the rest of the need (and the tax) from the Roth IRA.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from planner_engine.accounts import CashAccount, RothIra, TraditionalIra
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import CoveragePeriod, HealthPlan, YearRow
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus
from planner_engine.strategies.models import StrategyPlan, WithdrawalStrategy
from test_projection_properties import RULES

D = Decimal
ZERO_RETURNS = Assumptions(
    inflation=D("0.025"),
    returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)
ACA_2026 = HealthPlan(
    coverage=(
        CoveragePeriod(
            person="taxpayer", kind="aca", start_year=2026, end_year=2026, slcsp_annual=D(8000)
        ),
    )
)


def build(w: WithdrawalStrategy, *, roth: int = 300_000, wages: int = 0) -> Scenario:
    accounts = [
        AccountPlan(account=CashAccount(id="cash", balance=D(5_000))),
        AccountPlan(
            account=TraditionalIra(id="ira", balance=D(1_000_000)), asset_mix={"bonds": D(1)}
        ),
    ]
    if roth:
        accounts.append(
            AccountPlan(
                account=RothIra(
                    id="roth",
                    contributions=D(roth),
                    first_contribution_year=2000,
                ),
                asset_mix={"bonds": D(1)},
            )
        )
    return Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1964, 3, 2), wages=D(wages)),
        accounts=tuple(accounts),
        spending=SpendingPlan(annual=D(80_000)),
        assumptions=ZERO_RETURNS,
        health=ACA_2026,
        strategy=StrategyPlan(withdrawal=w),
    )


def run(w: WithdrawalStrategy, *, roth: int = 300_000, wages: int = 0) -> YearRow:
    return project_fixed(build(w, roth=roth, wages=wages), RULES).rows[0]


def drawn(row: YearRow, account: str) -> Decimal:
    return sum((x.amount for x in row.withdrawals if x.account_id == account), D(0))


def cap(pct: int, buffer: int = 0) -> WithdrawalStrategy:
    return WithdrawalStrategy(kind="cap_fill", magi_cap_fpl_pct=pct, magi_buffer_usd=buffer)


def test_baseline_goes_over_400_and_cap_fill_stays_at_it() -> None:
    base = run(WithdrawalStrategy())
    assert base.cliffs.magi["aca"] > 62_600
    row = run(cap(400))
    assert row.cliffs.magi["aca"] == 62_600  # the IRA draw stops exactly at the cap
    assert row.shortfall == 0
    assert drawn(row, "roth") > 0
    assert drawn(row, "cash") == 5_000  # cash first, no MAGI


def test_cap_250_binds_harder_than_400() -> None:
    wide, tight = run(cap(400)), run(cap(250))
    assert tight.cliffs.magi["aca"] == 39_125
    assert drawn(tight, "roth") > drawn(wide, "roth")
    assert drawn(tight, "ira") < drawn(wide, "ira")


def test_buffer_lowers_the_cap() -> None:
    assert run(cap(250, 5_000)).cliffs.magi["aca"] == 34_125


def test_income_alone_over_the_cap_is_flagged_not_drawn_against() -> None:
    # Wages of 50,000 are mandatory income, already over 250% (39,125) before any withdrawal.
    row = run(cap(250), wages=50_000)
    assert drawn(row, "ira") == 0
    assert row.cliffs.magi["aca"] == 50_000
    entry = next(t for t in row.trace if t.step == "cap_fill")
    assert entry.lines["over_cap_before_draws"] == 1
    assert "unavoidable" in entry.description


def test_no_cap_set_is_the_baseline_order() -> None:
    assert run(WithdrawalStrategy(kind="cap_fill")) == run(WithdrawalStrategy())


def test_need_beyond_non_magi_money_and_the_cap_is_a_shortfall_not_an_overrun() -> None:
    row = run(cap(400), roth=0)
    assert row.cliffs.magi["aca"] <= 62_600
    assert row.shortfall > 0 and row.shortfall_flag


def test_cap_applies_only_in_aca_years() -> None:
    # Two years, ACA in 2026 only: 2027 falls back to the baseline order (the IRA is drawn).
    s = Scenario(
        start_year=2026,
        end_year=2027,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1964, 3, 2)),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(5_000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(1_000_000)), asset_mix={"bonds": D(1)}
            ),
            AccountPlan(
                account=RothIra(id="roth", contributions=D(300_000), first_contribution_year=2000),
                asset_mix={"bonds": D(1)},
            ),
        ),
        spending=SpendingPlan(annual=D(80_000)),
        assumptions=ZERO_RETURNS,
        health=ACA_2026,
        strategy=StrategyPlan(withdrawal=cap(250)),
    )
    rows = project_fixed(s, RULES).rows
    assert rows[0].cliffs.magi["aca"] == 39_125
    assert drawn(rows[1], "ira") > 39_125
    assert drawn(rows[1], "roth") == 0
