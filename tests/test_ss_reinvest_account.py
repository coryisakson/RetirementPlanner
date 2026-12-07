"""The reinvested Social Security lives in its own ring-fenced taxable account `ss-reinvest`.

Synthetic couple only (same people as test_ss_early_reinvest.py): both claim at 62, so the pair is
paid 37,800 gross a year from 2028. The plan's own cash (20,000) and brokerage (20,000, basis
20,000) are gone in the first year; a large traditional IRA then pays the spending for decades.
Rules: the 2026 tables at 0% inflation. Growth is zero except where a test sets a return.
"""

from __future__ import annotations

import itertools
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import CashAccount, RothIra, TaxableAccount, TraditionalIra
from planner_engine.accounts.models import SS_REINVEST_ID
from planner_engine.accounts.money import ZERO
from planner_engine.inheritance import EstatePlan, Heir
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SocialSecurityPlan,
    SpendingPlan,
    YearRow,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.strategies.models import RothConversionPlan, StrategyPlan, WithdrawalStrategy

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
SS = SS_REINVEST_ID
FLAT = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
START = 2028


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def couple(
    *,
    ira: int = 2_000_000,
    roth: int = 0,
    spending: int = 60000,
    years: int = 20,
    returns: dict[str, Decimal] | None = None,
    mix: dict[str, Decimal] | None = None,
    strategy: StrategyPlan | None = None,
    on: bool = True,
    death_year: int | None = None,
    heirs: tuple[Heir, ...] = (),
) -> Scenario:
    accounts = [
        AccountPlan(account=CashAccount(id="cash", balance=D(20000)), asset_mix={"bonds": D(1)}),
        AccountPlan(
            account=TaxableAccount(id="brk", balance=D(20000), cost_basis=D(20000)),
            asset_mix={"stocks": D(1)},
        ),
        AccountPlan(account=TraditionalIra(id="ira", balance=D(ira)), asset_mix={"bonds": D(1)}),
    ]
    if roth:
        accounts.append(
            AccountPlan(
                account=RothIra(id="roth", contributions=D(roth), first_contribution_year=2000),
                asset_mix={"bonds": D(1)},
            )
        )
    return Scenario(
        start_year=START,
        end_year=START + years - 1,
        filing_status=FilingStatus.MFJ,
        taxpayer=PersonPlan(
            birth_date=date(1964, 7, 2),
            death_year=death_year,
            social_security=SocialSecurityPlan(pia_monthly=D(3000), claim_age_years=67),
        ),
        spouse=PersonPlan(
            birth_date=date(1965, 3, 2),
            death_year=death_year,
            social_security=SocialSecurityPlan(pia_monthly=D(1500), claim_age_years=70),
        ),
        accounts=tuple(accounts),
        spending=SpendingPlan(annual=D(spending), indexed=False),
        assumptions=Assumptions(inflation=D(0), returns=returns or dict(FLAT)),
        ss_claim_early_reinvest=on,
        ss_reinvest_asset_mix=mix,
        strategy=strategy or StrategyPlan(),
        estate=EstatePlan(heirs=heirs),
    )


def deposit(row: YearRow) -> Decimal:
    (entry,) = [t for t in row.trace if t.step == "ss_reinvest"]
    return entry.lines["net_reinvested"]


def sold_from_reserve(row: YearRow) -> Decimal:
    return sum((w.amount for w in row.withdrawals if w.account_id == SS), ZERO)


def test_reserve_is_not_sold_while_the_ira_pays_and_compounds(rules: list[TaxRules]) -> None:
    """The household's cash and brokerage (40,000) are gone in 2028; the IRA pays 60,000 a year
    from then on. The reserve is all-stock at 5%; every other account returns 0. Each year:
    balance(N+1) = balance(N) x 1.05 + that year's deposit (deposits land after growth), with
    nothing sold. (The old behaviour sold the whole brokerage balance every year.)"""
    r = D("0.05")
    rows = project(couple(returns={**FLAT, "stocks": r}, mix={"stocks": D(1)}), rules).rows
    assert rows[0].end_balances["brk"] == 0 and rows[0].end_balances["cash"] == 0
    assert all(sold_from_reserve(row) == 0 for row in rows)
    assert all(row.shortfall == 0 for row in rows)
    assert rows[0].end_balances[SS] == deposit(rows[0])
    for prev, row in itertools.pairwise(rows):
        assert prev.end_balances[SS] > 0
        assert row.start_balances[SS] == prev.end_balances[SS]
        expected = prev.end_balances[SS] * (1 + r) + deposit(row)
        assert abs(row.end_balances[SS] - expected) <= D("0.01")


def test_deposit_stream_future_value_over_twenty_years(rules: list[TaxRules]) -> None:
    """FV = sum over k = 1..N of d_k (1 + r)^(N - k), r = 5%, N = 20, d_k the year's net deposit
    (benefit less the tax it causes, read from the trace). Within $1."""
    r = D("0.05")
    rows = project(couple(returns={**FLAT, "stocks": r}, mix={"stocks": D(1)}), rules).rows
    n = len(rows)
    assert n == 20
    fv = sum((deposit(row) * (1 + r) ** (n - k) for k, row in enumerate(rows, start=1)), ZERO)
    assert abs(rows[-1].end_balances[SS] - fv) <= 1
    assert fv > D("37800") * n * D("0.9")  # compounding: far more than the deposits alone


def test_reserve_is_sold_last_when_everything_else_is_empty(rules: list[TaxRules]) -> None:
    """A 30,000 IRA against 60,000 of spending: cash, brokerage and IRA are gone in 2028-2029;
    only then is the reserve (zero return, so basis = balance and no gain) sold for the rest."""
    rows = project(couple(ira=30000, years=6), rules).rows
    assert sold_from_reserve(rows[0]) == 0  # cash, brokerage and IRA cover 2028
    sold = [r for r in rows if sold_from_reserve(r) > 0]
    assert sold
    for r in sold:
        assert r.end_balances["ira"] == 0 and r.end_balances["cash"] == 0
        assert r.end_balances["brk"] == 0
        line = next(w for w in r.withdrawals if w.account_id == SS)
        assert line.taxable == 0  # no gain at a zero return
    for r in sold:  # a shortfall means the whole reserve went; otherwise it paid in full
        assert (r.shortfall > 0) == (sold_from_reserve(r) == r.start_balances[SS])


def test_last_resort_sale_realizes_gain_on_basis_tracked_deposits(rules: list[TaxRules]) -> None:
    """After the IRA is empty the reserve (all stocks at 10%) is sold from its December 31
    balance B. Average cost: the gain on a partial sale of X is X x (B - b) / B, where the basis
    b is the deposits so far (growth is not basis)."""
    rows = project(
        couple(ira=150000, years=6, returns={**FLAT, "stocks": D("0.10")}, mix={"stocks": D(1)}),
        rules,
    ).rows
    sold = next(r for r in rows if sold_from_reserve(r) > 0)
    assert sold.shortfall == 0 and sold_from_reserve(sold) < sold.start_balances[SS]
    i = rows.index(sold)
    basis = sum((deposit(r) for r in rows[:i]), ZERO)  # the deposits made before that year
    balance = sold.start_balances[SS]
    assert balance > basis
    x = sold_from_reserve(sold)
    gain = sum((w.taxable for w in sold.withdrawals if w.account_id == SS), ZERO)
    assert abs(gain - x * (balance - basis) / balance) <= D("0.02")
    assert gain > 0


@pytest.mark.parametrize(
    "withdrawal",
    [
        WithdrawalStrategy(kind="baseline"),
        WithdrawalStrategy(kind="pretax_first"),
        WithdrawalStrategy(kind="proportional"),
        WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_12"),
        WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_12", fill_beyond_need=True),
        WithdrawalStrategy(kind="cap_fill", magi_cap_fpl_pct=400),
    ],
    ids=lambda w: f"{w.kind}-{w.fill_beyond_need}",
)
def test_every_withdrawal_policy_leaves_the_reserve_until_last(
    rules: list[TaxRules], withdrawal: WithdrawalStrategy
) -> None:
    """With an IRA and a Roth IRA that cover spending, no policy sells the reserve; with them
    gone (small balances) every policy sells it, and only after emptying them."""
    plan = StrategyPlan(withdrawal=withdrawal)
    rich = project(couple(ira=700_000, roth=700_000, years=10, strategy=plan), rules)
    assert all(sold_from_reserve(r) == 0 for r in rich.rows)
    # Nothing but the deposit enters the reserve (a fill-beyond-need surplus goes to cash).
    assert all(r.end_balances[SS] == r.start_balances[SS] + deposit(r) for r in rich.rows)
    poor = project(couple(ira=20000, roth=20000, years=5, strategy=plan), rules)
    sells = [r for r in poor.rows if sold_from_reserve(r) > 0]
    assert sells
    for r in sells:
        assert r.end_balances["ira"] == 0 and r.end_balances["roth"] == 0
        assert r.end_balances["cash"] == 0 and r.end_balances["brk"] == 0


def test_reserve_is_not_a_conversion_source_or_harvested(rules: list[TaxRules]) -> None:
    """Fixed Roth conversions draw only IRAs, and the 0% gain harvest never raises the reserve's
    basis (a sale is the only way its basis moves: nothing was sold, so no gain is realized)."""
    plan = StrategyPlan(
        roth_conversion=RothConversionPlan(kind="fixed", amount=D(10000)), ltcg_harvest=True
    )
    scenario = couple(
        roth=1, returns={**FLAT, "stocks": D("0.05")}, mix={"stocks": D(1)}, strategy=plan
    )
    rows = project(scenario, rules).rows
    assert all(sold_from_reserve(r) == 0 for r in rows)
    assert all(r.conversions > 0 for r in rows[:3])
    # Harvest adds basis without selling; the reserve's gain would show as realized gain only
    # through the brokerage (whose balance is 0 after 2028): no capital gain in later years.
    assert all(r.harvested_gains == 0 for r in rows[1:])


def test_estate_includes_the_reserve_with_a_stepped_up_basis(rules: list[TaxRules]) -> None:
    """Both die at the end of 2037; one heir. Gross estate = the ending total (the reserve
    included); the reserve (5% a year, so balance > deposits) passes as a taxable account whose
    gain is wiped out by the step-up: the heir pays no income tax on it (IRC 1014(a)(1))."""
    kid = Heir(id="kid", birth_date=date(1995, 1, 1))
    scenario = couple(
        years=10,
        returns={**FLAT, "stocks": D("0.05")},
        mix={"stocks": D(1)},
        death_year=2037,
        heirs=(kid,),
    )
    result = project(scenario, rules)
    last = result.rows[-1]
    assert last.end_balances[SS] > sum((deposit(r) for r in result.rows), ZERO)  # has a gain
    assert result.summary.gross_estate == last.end_total
    assert result.inheritance is not None
    (event,) = result.inheritance.events
    held = [a for h in event.heirs for a in h.accounts if a.account_id == SS]
    assert held and held[0].kind == "taxable"
    assert held[0].basis_step_up > 0 and held[0].income_tax == 0


def test_asset_mix_override_changes_only_the_reserve(rules: list[TaxRules]) -> None:
    """Stocks 10%, bonds 0%. Mirrored (the brokerage is all stocks) the reserve earns 10%;
    with `ss_reinvest_asset_mix` all bonds it earns 0; every other account is the same."""
    ret = {**FLAT, "stocks": D("0.10")}
    mirrored = project(couple(returns=ret, years=5), rules).rows
    bonds = project(couple(returns=ret, years=5, mix={"bonds": D(1)}), rules).rows
    for a, b in zip(mirrored, bonds, strict=True):
        assert {k: v for k, v in a.end_balances.items() if k != SS} == {
            k: v for k, v in b.end_balances.items() if k != SS
        }
    assert bonds[-1].end_balances[SS] == sum((deposit(r) for r in bonds), ZERO)  # no growth
    expected = mirrored[0].end_balances[SS] * D("1.10") + deposit(mirrored[1])
    assert abs(mirrored[1].end_balances[SS] - expected) <= D("0.01")


def test_no_taxable_account_in_the_plan_uses_the_default_mix(rules: list[TaxRules]) -> None:
    """With no brokerage to mirror the reserve is 60% stocks / 40% bonds. Stocks 10%, bonds 0%:
    it grows 6% a year."""
    scenario = couple(returns={**FLAT, "stocks": D("0.10")}, years=3)
    only_ira = scenario.model_copy(
        update={"accounts": tuple(p for p in scenario.accounts if p.account.id == "ira")}
    )
    rows = project(only_ira, rules).rows
    expected = rows[0].end_balances[SS] * D("1.06") + deposit(rows[1])
    assert abs(rows[1].end_balances[SS] - expected) <= D("0.01")


def test_flag_off_has_no_reserve_anywhere(rules: list[TaxRules]) -> None:
    result = project(couple(on=False), rules)
    assert SS not in result.model_dump_json()
