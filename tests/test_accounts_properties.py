"""Property tests for accounts and the one-year step (hypothesis).

- No balance or sub-balance that must be non-negative ever goes negative.
- Every withdrawal's tax-source mix sums to the withdrawal.
- Withdrawals cover spending plus tax, or the year is flagged as a shortfall with every account
  the policy may use emptied.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

from hypothesis import HealthCheck, event, given, settings
from hypothesis import strategies as st

from planner_engine.accounts import (
    Account,
    CashAccount,
    ConversionLayer,
    DrawContext,
    EmployerPlan,
    PlanFeatures,
    RothIra,
    TaxableAccount,
    TraditionalIra,
    available,
    withdraw,
)
from planner_engine.markets.returns import FixedReturns
from planner_engine.rules import FilingStatus, load_rules_file
from planner_engine.step import Household, PersonYear, YearInput, step_year

RULES = load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")
D = Decimal

money = st.integers(min_value=0, max_value=50_000_000).map(lambda c: D(c) / 100)
rates = st.decimals(min_value=D("-0.5"), max_value=D("0.3"), places=3)
# Birth dates that do not hit the null 1959 RMD cohort.
births = st.dates(min_value=date(1935, 1, 1), max_value=date(1995, 12, 31)).filter(
    lambda d: d.year != 1959
)


@st.composite
def accounts(draw: st.DrawFn) -> tuple[Account, ...]:
    bal = draw(money)
    basis = draw(money)
    conv_t, conv_n, contrib = draw(money), draw(money), draw(money)
    roth_floor = -int((conv_t + conv_n + contrib) * 100)
    roth_earn = D(draw(st.integers(min_value=roth_floor, max_value=10_000_000))) / 100
    pre, at_basis = draw(money), draw(money)
    at_earn = D(draw(st.integers(min_value=-int(at_basis * 100), max_value=5_000_000))) / 100
    roth_c = draw(money)
    roth_e = D(draw(st.integers(min_value=-int(roth_c * 100), max_value=5_000_000))) / 100
    first = draw(st.integers(min_value=2000, max_value=2026))
    sep = draw(st.none() | st.integers(min_value=2000, max_value=2030))
    return (
        CashAccount(id="cash", balance=draw(money)),
        TaxableAccount(
            id="tax",
            balance=bal,
            cost_basis=basis if bal else D(0),
            dividend_yield=draw(st.decimals(min_value=0, max_value=D("0.05"), places=3)),
            realized_gain_yield=draw(st.decimals(min_value=0, max_value=D("0.05"), places=3)),
        ),
        TraditionalIra(id="ira", balance=draw(money)),
        RothIra(
            id="roth",
            contributions=contrib,
            conversions=(
                ConversionLayer(year=min(first + 1, 2026), taxable=conv_t, nontaxable=conv_n),
            ),
            earnings=roth_earn,
            first_contribution_year=first,
        ),
        EmployerPlan(
            id="k",
            pre_tax=pre,
            after_tax_basis=at_basis,
            after_tax_earnings=at_earn,
            roth_contributions=roth_c,
            roth_earnings=roth_e,
            roth_first_contribution_year=first,
            separation_year=sep,
            features=PlanFeatures(allows_after_tax=True),
            forces_pro_rata=draw(st.booleans()),
        ),
    )


def _revalidated(account: Account) -> Account:
    """model_copy skips validation; re-validate to prove every Cents field is still >= 0."""
    return type(account).model_validate(account.model_dump())


@settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(
    accts=accounts(),
    born=births,
    on=st.dates(min_value=date(2026, 1, 1), max_value=date(2026, 12, 31)),
    share=st.decimals(min_value=D("0.01"), max_value=1, places=2),
)
def test_withdrawal_mix_sums_and_balances_stay_non_negative(
    accts: tuple[Account, ...], born: date, on: date, share: Decimal
) -> None:
    ctx = DrawContext(on=on, birth_date=born, rules=RULES)
    for a in accts:
        avail = available(a)
        if avail <= 0:
            continue
        amount = max((avail * share).quantize(D("0.01")), D("0.01"))
        after, rec = withdraw(a, amount, ctx, purpose="spending")
        assert sum(p.amount for p in rec.pieces) == rec.amount == amount
        assert sum(p.taxable for p in rec.pieces) == rec.ordinary_income + rec.capital_gain
        assert rec.additional_tax_base <= rec.early_exposed
        _revalidated(after)
        assert after.total == a.total - amount


@settings(max_examples=80, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(accts=accounts(), born=births, spending=money, wages=money, rate=rates, ss=money)
def test_step_covers_need_or_flags_shortfall(
    accts: tuple[Account, ...],
    born: date,
    spending: Decimal,
    wages: Decimal,
    rate: Decimal,
    ss: Decimal,
) -> None:
    hh = Household(
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonYear(birth_date=born, wages=wages, social_security_benefits=ss),
    )
    res = step_year(
        YearInput(year=2026, household=hh, accounts=accts, spending=spending),
        RULES,
        FixedReturns(default=rate),
    )
    for a in res.accounts:
        _revalidated(a)
    for w in res.withdrawals:
        assert sum(p.amount for p in w.pieces) == w.amount
    cf = res.cash_flow
    event("shortfall" if cf.shortfall else "surplus" if cf.surplus else "exact")
    event(f"withdrawals: {min(len(res.withdrawals), 3)}+")
    if res.penalties:
        event("penalty")
    cash_in = (
        cf.wages
        + cf.social_security
        + cf.pension
        - cf.contributions_paid
        + cf.required_distributions
        + cf.hsa_medical
        + cf.strategy_withdrawals
        + cf.policy_withdrawals
    )
    # cash in - (spending + tax) = surplus - shortfall
    assert cash_in - cf.spending - cf.tax == cf.surplus - cf.shortfall
    assert cf.surplus == 0 or cf.shortfall == 0
    if res.shortfall:
        # Every account the baseline policy may draw is empty (before growth: zero stays zero).
        assert all(a.total <= 0 for a in res.accounts), res.accounts
