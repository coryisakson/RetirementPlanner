"""One-year step: year order, baseline withdrawal order, gross-up for tax, shortfall, growth.

Hand calculations use the 2026 rules: single standard deduction $16,100, 10% to $12,400 then 12%
(Rev. Proc. 2025-32), and the Tax Table midpoint method below $100,000 ($50 rows from $3,000).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import (
    CashAccount,
    EmployerPlan,
    Hsa,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.markets.returns import FixedReturns
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.step import Household, PersonYear, YearInput, step_year

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
NO_GROWTH = FixedReturns()
BORN_62 = date(1964, 6, 1)  # 62 in 2026, past 59½ (2023-12-01)


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def single(born: date = BORN_62, **kw: object) -> Household:
    return Household(filing_status=FilingStatus.SINGLE, taxpayer=PersonYear(birth_date=born, **kw))


def test_baseline_order_cash_taxable_pre_tax_roth(rules: TaxRules) -> None:
    """Spending 30,000: cash 5,000, then taxable 20,000 (basis 20,000, no gain), then IRA 5,000.
    AGI 5,000 < standard deduction 16,100 -> tax 0, so no gross-up; Roth untouched."""
    accounts = (
        RothIra(id="roth", contributions=D(50000), first_contribution_year=2010),
        TraditionalIra(id="ira", balance=D(100000)),
        TaxableAccount(id="tax", balance=D(20000), cost_basis=D(20000)),
        CashAccount(id="cash", balance=D(5000)),
    )
    res = step_year(
        YearInput(year=2026, household=single(), accounts=accounts, spending=D(30000)),
        rules,
        NO_GROWTH,
    )
    assert [(w.account_id, w.amount) for w in res.withdrawals] == [
        ("cash", D(5000)),
        ("tax", D(20000)),
        ("ira", D(5000)),
    ]
    assert res.tax.total_tax == 0 and res.shortfall == 0 and res.cash_flow.surplus == 0
    assert {a.id: a.total for a in res.accounts} == {
        "roth": D(50000),
        "ira": D(95000),
        "tax": D(0),
        "cash": D(0),
    }


def test_gross_up_for_tax_hand_calc(rules: TaxRules) -> None:
    """Single, 62, only a $400,000 IRA, spending 40,000. The IRA withdrawal W must cover spending
    plus its own tax. Taxable income TI = W - 16,100; tax from the Tax Table row midpoint:
      W=40,000: TI 23,900, row 23,900-23,950, mid 23,925: 1,240 + 12% x 11,525 = 2,623
      W=42,623: TI 26,523, row 26,500-26,550, mid 26,525: 1,240 + 12% x 14,125 = 2,935
      W=42,935: TI 26,835, row 26,800-26,850, mid 26,825: 2,971
      W=42,971: TI 26,871, row 26,850-26,900, mid 26,875: 1,240 + 12% x 14,475 = 2,977
      W=42,977: TI 26,877, same row: 2,977 -> 42,977 - 2,977 = 40,000. Done."""
    res = step_year(
        YearInput(
            year=2026,
            household=single(),
            accounts=(TraditionalIra(id="ira", balance=D(400000)),),
            spending=D(40000),
        ),
        rules,
        NO_GROWTH,
    )
    assert [w.amount for w in res.withdrawals] == [D(42977)]
    assert res.tax.taxable_income == D(26877) and res.tax.total_tax == D(2977)
    assert res.shortfall == 0 and res.cash_flow.surplus == 0


def test_penalty_free_account_first_within_tier(rules: TaxRules) -> None:
    """Age 56 (born 1970-04-01), separated from the 401(k) employer in 2025 (the year turning 55):
    the 401(k) is penalty-free under the rule of 55, the IRA is not. Spending 10,000 comes from
    the 401(k) even though the IRA is listed first; AGI 10,000 < 16,100 -> tax 0."""
    accounts = (
        TraditionalIra(id="ira", balance=D(100000)),
        EmployerPlan(id="k", pre_tax=D(100000), separation_year=2025),
    )
    res = step_year(
        YearInput(
            year=2026, household=single(date(1970, 4, 1)), accounts=accounts, spending=D(10000)
        ),
        rules,
        NO_GROWTH,
    )
    assert [(w.account_id, w.amount) for w in res.withdrawals] == [("k", D(10000))]
    assert res.penalties == () and res.tax.total_tax == 0


def test_shortfall_flagged(rules: TaxRules) -> None:
    """Only $1,000 cash for $5,000 of spending: shortfall 4,000, flagged in the trace."""
    res = step_year(
        YearInput(
            year=2026,
            household=single(),
            accounts=(CashAccount(id="c", balance=D(1000)),),
            spending=D(5000),
        ),
        rules,
        NO_GROWTH,
    )
    assert res.shortfall == D(4000) and res.cash_flow.shortfall == D(4000)
    assert any("shortfall" in t.description for t in res.trace if t.step == "gross_up")


def test_growth_interest_dividends_and_basis(rules: TaxRules) -> None:
    """No flows. Cash 10,000 at 4% -> interest 400. Brokerage 100,000 (basis 50,000) at 7% total
    return with a 2% qualified dividend yield -> dividends 2,000 taxed and reinvested: balance
    107,000, basis 52,000. Roth IRA 20,000 at 7% -> earnings +1,400. AGI 2,400 -> tax 0."""
    accounts = (
        CashAccount(id="c", balance=D(10000)),
        TaxableAccount(id="t", balance=D(100000), cost_basis=D(50000), dividend_yield=D("0.02")),
        RothIra(id="r", contributions=D(20000), first_contribution_year=2015),
    )
    returns = FixedReturns(default=D("0.07"), by_kind={"cash": D("0.04")})
    res = step_year(YearInput(year=2026, household=single(), accounts=accounts), rules, returns)
    c, t, r = res.accounts
    assert isinstance(t, TaxableAccount) and isinstance(r, RothIra)
    assert c.total == D(10400) and (t.balance, t.cost_basis) == (D(107000), D(52000))
    assert (r.contributions, r.earnings) == (D(20000), D(1400))
    ti = res.tax_input
    assert (ti.taxable_interest, ti.ordinary_dividends, ti.qualified_dividends) == (
        D(400),
        D(2000),
        D(2000),
    )


def test_wages_contributions_and_hsa_medical(rules: TaxRules) -> None:
    """Working year, age 45: wages 100,000; 401(k) deferral 20,000 at 25% Roth -> 15,000 pre-tax
    off wages (W-2 box 1 85,000), 5,000 Roth; HSA 4,400 (self-only limit) is an adjustment; HSA
    pays 1,000 of medical costs. Spending 50,000 including the medical 1,000.
    Cash: 100,000 - 20,000 - 4,400 + 1,000 = 76,600 before tax.
    AGI 85,000 - 4,400 = 80,600; TI 64,500 (row 64,500-64,550, mid 64,525):
      1,240 + 12% x 38,000 (4,560) + 22% x 14,125 (3,107.50) = 8,907.50 -> 8,908.
    Surplus 76,600 - 50,000 - 8,908 = 17,692 to cash."""
    from planner_engine.accounts import ContributionInput

    accounts = (
        EmployerPlan(id="k", roth_percentage=D("0.25")),
        Hsa(id="hsa", balance=D(3000)),
        CashAccount(id="c"),
    )
    res = step_year(
        YearInput(
            year=2026,
            household=single(date(1981, 1, 1), wages=D(100000)),
            accounts=accounts,
            spending=D(50000),
            medical_expenses=D(1000),
            contributions=(
                ContributionInput(account_id="k", employee_deferral=D(20000)),
                ContributionInput(account_id="hsa", amount=D(4400)),
            ),
        ),
        rules,
        NO_GROWTH,
    )
    assert res.tax_input.wages == D(85000) and res.tax_input.adjustments == D(4400)
    assert res.tax.agi == D(80600) and res.tax.total_tax == D(8908)
    assert res.cash_flow.hsa_medical == D(1000)
    assert res.cash_flow.surplus == D(17692) and res.cash_flow.surplus_spent == D(17692)
    k, hsa, c = res.accounts
    assert isinstance(k, EmployerPlan) and (k.pre_tax, k.roth_contributions) == (D(15000), D(5000))
    assert hsa.total == D(6400) and c.total == 0  # the surplus is spent, not deposited


def test_rules_year_must_match(rules: TaxRules) -> None:
    with pytest.raises(ValueError, match="rules are for 2026"):
        step_year(YearInput(year=2027, household=single(), accounts=()), rules, NO_GROWTH)


def test_step_is_deterministic(rules: TaxRules) -> None:
    inp = YearInput(
        year=2026,
        household=single(),
        accounts=(TraditionalIra(id="ira", balance=D(400000)),),
        spending=D(40000),
    )
    assert step_year(inp, rules, NO_GROWTH) == step_year(inp, rules, NO_GROWTH)
