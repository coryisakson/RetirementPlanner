"""Golden tests for accounts, RMDs, early access, Roth ordering, QCDs and 72(t) SEPP.

Each test cites its source (IRS publication, notice or regulation) or writes the hand calculation
out. Amounts are dollars; RMDs are rounded up to the cent (the IRS examples show whole dollars).

Sources:
- Pub. 590-B (2025): https://www.irs.gov/pub/irs-pdf/p590b.pdf
- Pub. 575 (2025): https://www.irs.gov/pub/irs-pdf/p575.pdf
- Notice 2022-6: https://www.irs.gov/pub/irs-drop/n-22-06.pdf
- Notice 2025-67: https://www.irs.gov/pub/irs-drop/n-25-67.pdf
- Treas. Reg. 1.401(a)(9)-2, -8 (T.D. 10001):
  https://www.govinfo.gov/content/pkg/FR-2024-07-19/html/2024-14542.htm
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import (
    CashAccount,
    ContributionInput,
    Contributor,
    ConversionLayer,
    DrawContext,
    EmployerPlan,
    PlanFeatures,
    RothIra,
    SeppMethod,
    SeppPlan,
    TaxableAccount,
    TaxTreatment,
    TraditionalIra,
    account_rmd,
    apply_contributions,
    rmd_requirements,
    sepp_payment,
    withdraw,
)
from planner_engine.markets.returns import FixedReturns
from planner_engine.rules import FilingStatus, RulesBlockedError, TaxRules, load_rules_file
from planner_engine.step import Household, PersonYear, YearInput, step_year
from planner_engine.strategies.withdrawal_order import WithdrawalRequest
from planner_engine.tax import Person, TaxInput, compute_federal_tax

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
NO_GROWTH = FixedReturns()


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def ctx(rules: TaxRules, born: date, on: date, *, sepp: bool = False) -> DrawContext:
    return DrawContext(on=on, birth_date=born, rules=rules, sepp_payment=sepp)


def single(born: date, **kw: object) -> Household:
    return Household(filing_status=FilingStatus.SINGLE, taxpayer=PersonYear(birth_date=born, **kw))


# --- RMDs -------------------------------------------------------------------------------------


def test_rmd_pub590b_table_iii_example(rules: TaxRules) -> None:
    """Pub. 590-B ch. 1 "Distributions during your lifetime", Example: balance at the end of 2025
    $100,000, owner turns 75 in 2026, Table III denominator 24.6, RMD "$4,065 ($100,000 ÷ 24.6)".
    Owner born 1951-06-01: applicable age 73 (born 1951-1958, Reg. 1.401(a)(9)-2(b)(2)).
    100,000 / 24.6 = 4,065.0406..., rounded up to the cent = 4,065.05."""
    ira = TraditionalIra(id="ira", balance=D("100000"))
    r = account_rmd(ira, 2026, date(1951, 6, 1), rules)
    assert r is not None
    assert (r.age, r.divisor, r.applicable_age, r.first_year) == (75, D("24.6"), D(73), 2024)
    assert r.amount == D("4065.05")


def test_rmd_pub590b_justin_first_year(rules: TaxRules) -> None:
    """Pub. 590-B "More than minimum received", Example: Justin turned 73 on 2025-12-15; balance
    2024-12-31 $38,400; RMD for 2025 "$1,450 ($38,400 ÷ 26.5)". 38,400 / 26.5 = 1,449.0566 ->
    1,449.06 to the cent (the IRS rounds to $1,450 in the text).

    For 2026 the publication divides $34,800 by 26.5 "(the applicable denominator for age 73)",
    but Justin is 74 on his 2026 birthday and the same publication says to use the age "as of your
    birthday in 2026": 34,800 / 25.5 = 1,364.705... -> 1,364.71. We follow the rule, not the
    example's denominator."""
    born = date(1952, 12, 15)
    r25 = account_rmd(TraditionalIra(id="ira", balance=D("38400")), 2025, born, rules)
    assert r25 is not None and r25.first_year == 2025 and r25.amount == D("1449.06")
    r26 = account_rmd(TraditionalIra(id="ira", balance=D("34800")), 2026, born, rules)
    assert r26 is not None and (r26.age, r26.divisor, r26.amount) == (74, D("25.5"), D("1364.71"))


def test_rmd_before_first_year_and_roth_exempt(rules: TaxRules) -> None:
    """Born 1954-02-01: reaches 73 in 2027, so no 2026 RMD. Roth IRAs and designated Roth have no
    lifetime RMD (Pub. 590-B ch. 2; Pub. 575 "designated Roth account ... at any age")."""
    assert (
        account_rmd(TraditionalIra(id="i", balance=D(1000)), 2026, date(1954, 2, 1), rules) is None
    )
    roth = RothIra(id="r", contributions=D(5000), first_contribution_year=2010)
    assert account_rmd(roth, 2026, date(1940, 1, 1), rules) is None
    plan = EmployerPlan(
        id="k", roth_contributions=D(50000), roth_first_contribution_year=2015, separation_year=2010
    )
    assert account_rmd(plan, 2026, date(1940, 1, 1), rules) is None  # Roth-only plan


def test_rmd_1959_cohort_blocks_only_that_cohort(rules: TaxRules) -> None:
    """The applicable age for owners born in 1959 is null in the rules (final regs reserve it):
    an RMD computation for such an owner raises the blocking error; 1958 and 1960 do not."""
    ira = TraditionalIra(id="ira", balance=D(100000))
    with pytest.raises(RulesBlockedError, match=r"applicable_age_by_birth_date\[3\]"):
        account_rmd(ira, 2026, date(1959, 5, 5), rules)
    assert account_rmd(ira, 2026, date(1958, 5, 5), rules) is None  # 73 in 2031
    assert account_rmd(ira, 2026, date(1960, 5, 5), rules) is None  # 75 in 2035
    # No RMD-subject balance: nothing to block.
    roth = RothIra(id="r", contributions=D(1), first_contribution_year=2020)
    assert account_rmd(roth, 2026, date(1959, 5, 5), rules) is None


def test_rmd_still_working_exception(rules: TaxRules) -> None:
    """Pub. 575 "Required beginning date": a plan's RBD is April 1 after the later of the year
    reaching 73 and the year of retirement from the employer maintaining the plan; 5% owners get no
    delay; IRAs never do. Owner born 1951-06-01 (75 in 2026), plan pre-tax $246,000:
    - still employed (no separation year): no plan RMD; the IRA ($100,000) still owes 4,065.05.
    - 5% owner: plan RMD 246,000 / 24.6 = 10,000.00.
    - separated in 2026: 2026 is a distribution year, 10,000.00."""
    born = date(1951, 6, 1)
    working = EmployerPlan(id="k", pre_tax=D(246000))
    assert account_rmd(working, 2026, born, rules) is None
    ira = account_rmd(TraditionalIra(id="ira", balance=D(100000)), 2026, born, rules)
    assert ira is not None and ira.amount == D("4065.05")
    owner5 = working.model_copy(update={"five_percent_owner": True})
    assert (r := account_rmd(owner5, 2026, born, rules)) is not None and r.amount == D(10000)
    left = working.model_copy(update={"separation_year": 2026})
    assert (r := account_rmd(left, 2026, born, rules)) is not None and r.amount == D(10000)
    no_checkbox = working.model_copy(update={"still_working_rmd_exception": False})
    assert account_rmd(no_checkbox, 2026, born, rules) is not None


def test_rmd_aggregation_iras_vs_plans(rules: TaxRules) -> None:
    """Pub. 590-B: figure each IRA's RMD separately, then "take the total from any one or more of
    the IRAs"; each 401(k) plan's RMD comes from that plan (Reg. 1.401(a)(9)-8(a)).
    Owner born 1951-06-01, age 75 (24.6), 2026:
      IRA A $100,000 -> 4,065.05; IRA B $50,000 -> 2,032.53 (2,032.5203 up); IRA group 6,097.58
      401(k) $123,000 -> 5,000.00 (from the plan only).
    The step takes the IRA group pro rata to balance (2/3, 1/3): A 4,065.05, B 2,032.53."""
    born = date(1951, 6, 1)
    accounts = (
        TraditionalIra(id="a", balance=D(100000)),
        TraditionalIra(id="b", balance=D(50000)),
        EmployerPlan(id="k", pre_tax=D(123000), separation_year=2015),
        CashAccount(id="cash", balance=D(0)),
    )
    reqs = rmd_requirements(accounts, 2026, {"taxpayer": born}, rules)
    assert {r.account_id: r.amount for r in reqs} == {
        "a": D("4065.05"),
        "b": D("2032.53"),
        "k": D("5000.00"),
    }
    res = step_year(
        YearInput(year=2026, household=single(born), accounts=accounts), rules, NO_GROWTH
    )
    taken = {w.account_id: w.amount for w in res.withdrawals if w.purpose == "rmd"}
    assert taken == {"a": D("4065.05"), "b": D("2032.53"), "k": D("5000.00")}
    assert {g.group: g.required for g in res.rmd_groups} == {
        "ira:taxpayer": D("6097.58"),
        "plan:k": D("5000.00"),
    }


def test_rmd_from_plan_includes_after_tax_pro_rata(rules: TaxRules) -> None:
    """BRIEF 3.2f: the after-tax 401(k) sub-balance is in the RMD base, basis out pro rata. Plan:
    pre-tax 200,000, after-tax basis 40,000 + earnings 6,000, designated Roth 100,000 (exempt).
    Base 246,000 / 24.6 = 10,000.00. Pro rata over pre-tax/after-tax 200:46 -> 8,130.08 and
    1,869.92; after-tax part basis 40/46 = 1,626.02 tax-free, 243.90 taxable.
    Taxable total 8,130.08 + 243.90 = 8,373.98."""
    born = date(1951, 6, 1)
    plan = EmployerPlan(
        id="k",
        pre_tax=D(200000),
        after_tax_basis=D(40000),
        after_tax_earnings=D(6000),
        roth_contributions=D(100000),
        roth_first_contribution_year=2012,
        separation_year=2016,
        features=PlanFeatures(allows_after_tax=True),
    )
    res = step_year(
        YearInput(year=2026, household=single(born), accounts=(plan,)), rules, NO_GROWTH
    )
    (w,) = [w for w in res.withdrawals if w.purpose == "rmd"]
    assert w.amount == D("10000.00")
    pieces = {p.source: p.amount for p in w.pieces}
    assert pieces == {
        "pre_tax": D("8130.08"),
        "after_tax.basis": D("1626.02"),
        "after_tax.earnings": D("243.90"),
    }
    assert w.ordinary_income == D("8373.98")


# --- QCDs -------------------------------------------------------------------------------------


def test_qcd_counts_toward_rmd_and_stays_out_of_income(rules: TaxRules) -> None:
    """Pub. 590-B: a QCD counts toward the RMD and is not taxable; age 70½+; limit $111,000 for
    2026 (Notice 2025-67). Owner born 1951-06-01, IRA $100,000, RMD 4,065.05, giving 3,000:
    QCD 3,000 (not income), remaining RMD 1,065.05 taxable."""
    born = date(1951, 6, 1)
    hh = single(born, qcd_giving=D(3000))
    res = step_year(
        YearInput(
            year=2026,
            household=hh,
            accounts=(TraditionalIra(id="ira", balance=D(100000)), CashAccount(id="c")),
        ),
        rules,
        NO_GROWTH,
    )
    qcd = [w for w in res.withdrawals if w.qcd]
    rmd = [w for w in res.withdrawals if w.purpose == "rmd"]
    assert [w.amount for w in qcd] == [D(3000)] and qcd[0].ordinary_income == 0
    assert [w.amount for w in rmd] == [D("1065.05")]
    assert res.tax_input.retirement_distributions == D("1065.05")


def test_qcd_limit_and_age(rules: TaxRules) -> None:
    """Giving $150,000 at 75: QCD capped at $111,000 (Notice 2025-67). Owner born 1956-08-01 is
    69 and 5 months on 2026-01-01, under 70½ (reached 2027-02-01): no QCD."""
    ira = TraditionalIra(id="ira", balance=D(500000))
    res = step_year(
        YearInput(
            year=2026,
            household=single(date(1951, 6, 1), qcd_giving=D(150000)),
            accounts=(ira, CashAccount(id="c")),
        ),
        rules,
        NO_GROWTH,
    )
    assert sum(w.amount for w in res.withdrawals if w.qcd) == D(111000)
    res = step_year(
        YearInput(
            year=2026,
            household=single(date(1956, 8, 1), qcd_giving=D(5000)),
            accounts=(ira, CashAccount(id="c")),
        ),
        rules,
        NO_GROWTH,
    )
    assert not [w for w in res.withdrawals if w.qcd]


# --- early access -------------------------------------------------------------------------------


def test_rule_of_55_this_plan_only(rules: TaxRules) -> None:
    """Pub. 575 "Separation from service": no 10% tax on a plan distribution after separating in
    or after the year turning 55; that plan only, not IRAs. Owner born 1971-09-10 (55 in 2026),
    $10,000 drawn 2026-03-01:
      plan, separated 2026: exception (rule of 55), additional tax 0
      plan, separated 2025 (age 54 that year; Pub. 575's George example): 10% = 1,000.00
      IRA: no rule of 55, 1,000.00"""
    born, on = date(1971, 9, 10), date(2026, 3, 1)
    plan = EmployerPlan(id="k", pre_tax=D(100000), separation_year=2026)
    _, w = withdraw(plan, D(10000), ctx(rules, born, on), purpose="spending")
    assert w.exception and "rule of 55" in w.exception and w.additional_tax == 0
    early = plan.model_copy(update={"separation_year": 2025})
    _, w = withdraw(early, D(10000), ctx(rules, born, on), purpose="spending")
    assert w.exception is None and w.additional_tax == D("1000.00")
    _, w = withdraw(
        TraditionalIra(id="i", balance=D(10000)), D(10000), ctx(rules, born, on), purpose="spending"
    )
    assert w.exception is None and w.additional_tax == D("1000.00")


def test_public_safety_age_50_or_25_years(rules: TaxRules) -> None:
    """Pub. 575: qualified public safety employees, separation at the earlier of 50 or 25 years of
    service. Born 1976-01-01 (50 in 2026), separated 2026: exception. Born 1980 (46), 25 years of
    service: exception. Born 1980 with 20 years: penalized 10% of 5,000 = 500.00."""
    on = date(2026, 6, 1)
    plan = EmployerPlan(
        id="k",
        pre_tax=D(50000),
        separation_year=2026,
        public_safety_employee=True,
        years_of_service_at_separation=20,
    )
    _, w = withdraw(plan, D(5000), ctx(rules, date(1976, 1, 1), on), purpose="spending")
    assert w.exception and "72(t)(10)" in w.exception
    long = plan.model_copy(update={"years_of_service_at_separation": 25})
    _, w = withdraw(long, D(5000), ctx(rules, date(1980, 1, 1), on), purpose="spending")
    assert w.exception and "72(t)(10)" in w.exception
    _, w = withdraw(plan, D(5000), ctx(rules, date(1980, 1, 1), on), purpose="spending")
    assert w.additional_tax == D("500.00")


def test_age_59_half_boundary(rules: TaxRules) -> None:
    """Pub. 590-B: 10% before 59½. Born 1966-08-31: 59½ on 2026-02-28 (six calendar months after
    the 59th birthday, clamped to the month's end). Drawn 2026-02-27: 10% of 2,000 = 200.00;
    drawn 2026-02-28: none."""
    ira = TraditionalIra(id="i", balance=D(2000))
    born = date(1966, 8, 31)
    _, w = withdraw(ira, D(2000), ctx(rules, born, date(2026, 2, 27)), purpose="spending")
    assert w.additional_tax == D("200.00")
    _, w = withdraw(ira, D(2000), ctx(rules, born, date(2026, 2, 28)), purpose="spending")
    assert w.additional_tax == 0 and w.exception and "59½" in w.exception


def test_457b_not_subject_to_additional_tax(rules: TaxRules) -> None:
    """IRC 72(t) applies to 4974(c) qualified plans; a 457(b) plan is not one (Notice 2022-6 sec.
    2.01 lists 401, 403(a), 403(b) and IRAs). Age 40, $3,000 from a 457(b): ordinary income, no
    additional tax."""
    plan = EmployerPlan(id="g", plan_type="457b", pre_tax=D(3000))
    _, w = withdraw(
        plan, D(3000), ctx(rules, date(1986, 1, 1), date(2026, 1, 1)), purpose="spending"
    )
    assert w.ordinary_income == D(3000) and w.additional_tax == 0


def test_penalty_line_in_tax_result(rules: TaxRules) -> None:
    """Form 5329 line 3 -> line 4 (10%) -> Schedule 2 line 8, its own line in the tax result.
    Single, age 45, $10,000 traditional IRA withdrawal, no other income: AGI 10,000, standard
    deduction 16,100 (Rev. Proc. 2025-32) -> taxable income 0, income tax 0; additional tax
    10% x 10,000 = 1,000; total tax 1,000."""
    tax = compute_federal_tax(
        TaxInput(
            filing_status=FilingStatus.SINGLE,
            taxpayer=Person(age=45),
            retirement_distributions=D(10000),
            early_distributions_subject_to_additional_tax=D(10000),
        ),
        rules,
    )
    assert (tax.income_tax, tax.additional_tax_on_early_distributions, tax.total_tax) == (
        0,
        D(1000),
        D(1000),
    )
    assert any(t.step == "additional_tax_early_distributions" for t in tax.trace)


def test_penalty_line_through_the_step(rules: TaxRules) -> None:
    """Same facts through the one-year step: a $10,000 strategy withdrawal from an IRA at 45
    (born 1981-03-01), spending 0. Penalty line 1,000.00; tax 1,000; the remaining 9,000 is
    surplus, deposited to cash."""
    res = step_year(
        YearInput(
            year=2026,
            household=single(date(1981, 3, 1)),
            accounts=(TraditionalIra(id="ira", balance=D(50000)), CashAccount(id="c")),
            strategy_withdrawals=(WithdrawalRequest(account_id="ira", amount=D(10000)),),
        ),
        rules,
        NO_GROWTH,
    )
    assert [(p.kind, p.base, p.tax) for p in res.penalties] == [
        ("early_distribution", D(10000), D("1000.00"))
    ]
    assert res.tax.total_tax == D(1000)
    assert res.cash_flow.surplus == D(9000)
    # The 9,000 left after the 1,000 penalty is spent (extra spending), not deposited.
    assert res.cash_flow.surplus_spent == D(9000)
    assert {a.id: a.total for a in res.accounts} == {"ira": D(40000), "c": D(0)}


# --- Roth ordering and seasoning --------------------------------------------------------------


def test_roth_ordering_pub590b_amelia(rules: TaxRules) -> None:
    """Pub. 590-B ch. 2 "Ordering Rules", Amelia: converted $80,000 on 2021-10-15 ($20,000 basis,
    $60,000 included in income); regular contribution $5,000 in 2025; $7,000 distribution on
    2025-11-08 at age 60. "The first $5,000 ... is a return of Amelia's regular contribution";
    "The next $2,000 ... isn't includible in income because it was included previously."
    Not qualified (5-year period from 2021 ends with 2025), but no 10% tax at 60."""
    roth = RothIra(
        id="r",
        contributions=D(5000),
        conversions=(ConversionLayer(year=2021, taxable=D(60000), nontaxable=D(20000)),),
        first_contribution_year=2021,
    )
    after, w = withdraw(
        roth, D(7000), ctx(rules, date(1965, 3, 1), date(2025, 11, 8)), purpose="spending"
    )
    assert [(p.source, p.amount, p.treatment) for p in w.pieces] == [
        ("contributions", D(5000), TaxTreatment.BASIS),
        ("conversion_2021.taxable", D(2000), TaxTreatment.BASIS),
    ]
    assert w.ordinary_income == 0 and w.additional_tax == 0
    assert isinstance(after, RothIra) and after.conversions[0].taxable == D(58000)


@pytest.mark.parametrize(
    ("on", "tax"), [(date(2025, 12, 31), D("2000.00")), (date(2026, 1, 1), D(0))]
)
def test_roth_ladder_seasoning_day_before_and_after(
    rules: TaxRules, on: date, tax: Decimal
) -> None:
    """Pub. 590-B: the 5-year period for a conversion starts "with the first day of your tax year
    in which you convert", so a 2021 conversion is seasoned on 2026-01-01. Owner born 1976-05-01
    (age 49-50, under 59½), no regular contributions, 2021 layer $20,000 taxable:
    $20,000 drawn 2025-12-31 -> 10% x 20,000 = 2,000.00 (not income again);
    drawn 2026-01-01 -> 0."""
    roth = RothIra(
        id="r",
        conversions=(ConversionLayer(year=2021, taxable=D(20000)),),
        earnings=D(3000),
        first_contribution_year=2021,
    )
    _, w = withdraw(roth, D(20000), ctx(rules, date(1976, 5, 1), on), purpose="spending")
    assert w.ordinary_income == 0 and w.additional_tax == tax


def test_roth_earnings_nonqualified_taxed_and_penalized(rules: TaxRules) -> None:
    """Ordering step 3: after contributions (10,000) and conversions (none), earnings are taxable
    and, before 59½, get the 10% tax. $12,000 at 45: 10,000 basis, 2,000 earnings -> income
    2,000, additional tax 200.00."""
    roth = RothIra(id="r", contributions=D(10000), earnings=D(4000), first_contribution_year=2015)
    _, w = withdraw(
        roth, D(12000), ctx(rules, date(1981, 1, 1), date(2026, 6, 1)), purpose="spending"
    )
    assert w.ordinary_income == D(2000) and w.additional_tax == D("200.00")


def test_roth_qualified_after_59_half_and_five_years(rules: TaxRules) -> None:
    """Qualified: age 59½ and 5 tax years from the first contribution year. Born 1960-01-01,
    first contribution 2021 -> qualified from 2026: all tax-free, including earnings."""
    roth = RothIra(id="r", contributions=D(1000), earnings=D(9000), first_contribution_year=2021)
    _, w = withdraw(
        roth, D(10000), ctx(rules, date(1960, 1, 1), date(2026, 1, 1)), purpose="spending"
    )
    assert {p.treatment for p in w.pieces} == {TaxTreatment.QUALIFIED_ROTH}
    assert w.ordinary_income == 0
    _, w = withdraw(
        roth.model_copy(update={"first_contribution_year": 2022}),
        D(10000),
        ctx(rules, date(1960, 1, 1), date(2026, 1, 1)),
        purpose="spending",
    )
    assert w.ordinary_income == D(9000) and w.additional_tax == 0  # 2022 + 5 = 2027; over 59½


def test_designated_roth_nonqualified_pro_rata(rules: TaxRules) -> None:
    """Pub. 575: a nonqualified designated Roth distribution is a separate contract, basis and
    earnings pro rata. Contributions 30,000, earnings 10,000; $8,000 at 50 from the Roth source:
    basis 8,000 x 30/40 = 6,000; earnings 2,000 taxable; 10% = 200.00. The 5-tax-year period
    from 2025 makes 2030 the first qualified year (Pub. 575)."""
    plan = EmployerPlan(
        id="k",
        roth_contributions=D(30000),
        roth_earnings=D(10000),
        roth_first_contribution_year=2025,
    )
    _, w = withdraw(
        plan,
        D(8000),
        ctx(rules, date(1976, 1, 1), date(2026, 6, 1)),
        purpose="spending",
        sources=("roth",),
    )
    assert {p.source: p.amount for p in w.pieces} == {
        "roth.contributions": D(6000),
        "roth.earnings": D(2000),
    }
    assert w.additional_tax == D("200.00")


# --- basis -------------------------------------------------------------------------------------


def test_after_tax_basis_pro_rata_pub575_ann_brown(rules: TaxRules) -> None:
    """Pub. 575 "Distributions before annuity starting date", Ann Brown: $50,000 distribution,
    $10,000 cost, $100,000 balance: "She can exclude $5,000". Plan: pre-tax 90,000 + after-tax
    basis 10,000; drawn from both sources pro rata: 45,000 pre-tax + 5,000 after-tax basis.
    Age 62, so no additional tax."""
    plan = EmployerPlan(
        id="k",
        pre_tax=D(90000),
        after_tax_basis=D(10000),
        features=PlanFeatures(allows_after_tax=True),
    )
    after, w = withdraw(
        plan,
        D(50000),
        ctx(rules, date(1964, 1, 1), date(2026, 6, 1)),
        purpose="spending",
        sources=("pre_tax", "after_tax"),
    )
    tax_free = sum(p.amount for p in w.pieces if p.treatment is TaxTreatment.BASIS)
    assert tax_free == D(5000) and w.ordinary_income == D(45000)
    assert isinstance(after, EmployerPlan) and after.after_tax_basis == D(5000)


def test_brokerage_average_cost_basis(rules: TaxRules) -> None:
    """Hand calc, average cost: balance 100,000, basis 60,000; sell 25,000 -> basis 25,000 x 0.6
    = 15,000, long-term gain 10,000; left balance 75,000, basis 45,000. A loss account (balance
    40,000, basis 50,000) selling 8,000: basis 10,000, gain -2,000."""
    acct = TaxableAccount(id="t", balance=D(100000), cost_basis=D(60000))
    after, w = withdraw(
        acct, D(25000), ctx(rules, date(1980, 1, 1), date(2026, 1, 1)), purpose="spending"
    )
    assert w.capital_gain == D(10000)
    assert isinstance(after, TaxableAccount)
    assert (after.balance, after.cost_basis) == (D(75000), D(45000))
    loss = TaxableAccount(id="t", balance=D(40000), cost_basis=D(50000))
    _, w = withdraw(
        loss, D(8000), ctx(rules, date(1980, 1, 1), date(2026, 1, 1)), purpose="spending"
    )
    assert w.capital_gain == D(-2000) and sum(p.amount for p in w.pieces) == D(8000)


# --- 72(t) SEPP -------------------------------------------------------------------------------

SEPP_BORN = date(1976, 3, 15)


def _sepp(method: SeppMethod, **kw: object) -> SeppPlan:
    base: dict[str, object] = {
        "account_id": "ira",
        "method": method,
        "first_payment_date": date(2026, 1, 2),
        "starting_balance": D(500000),
        "interest_rate": D("0.05"),
        "federal_midterm_rate": D("0.04"),
    }
    base.update(kw)
    return SeppPlan.model_validate(base)


def test_sepp_fixed_amortization_notice_2022_6(rules: TaxRules) -> None:
    """Notice 2022-6 sec. 3.01(b) fixed amortization, Uniform Lifetime Table (Appendix A).
    The notice has no numeric example; hand calculation:
      owner born 1976-03-15, first payment 2026-01-02, age on 2026 birthday 50 -> n = 48.5
      rate 5%: allowed, the cap is max(5%, 120% x 4.00% = 4.80%) = 5% (sec. 3.02(c))
      balance 500,000 (2025-12-31, sec. 3.02(d))
      (1.05)^48.5 = e^(48.5 x 0.04879016417) = e^2.36632296 = 10.65813
      payment = 500,000 x 0.05 / (1 - 1/10.65813) = 25,000 / 0.906175 = 27,588.5
      (carried at full Decimal precision: 27,588.49 to the cent)
    Same payment in 2027 regardless of balance. RMD method instead: 500,000 / 48.5 = 10,309.28.
    Lock-in: later of 2031-01-02 (5 years) and 2035-09-15 (59½)."""
    p = sepp_payment(_sepp(SeppMethod.FIXED_AMORTIZATION), 2026, D(500000), SEPP_BORN, rules)
    assert p.scheduled == D("27588.49")
    assert p.lock_in_ends == date(2035, 9, 15) and p.required
    p27 = sepp_payment(_sepp(SeppMethod.FIXED_AMORTIZATION), 2027, D(480000), SEPP_BORN, rules)
    assert p27.scheduled == D("27588.49")
    rmd = sepp_payment(_sepp(SeppMethod.RMD), 2026, D(500000), SEPP_BORN, rules)
    assert rmd.scheduled == D("10309.28")
    single_life = _sepp(SeppMethod.RMD, table="single_life")
    assert sepp_payment(single_life, 2026, D(362000), SEPP_BORN, rules).scheduled == D(10000)


def test_sepp_rate_cap(rules: TaxRules) -> None:
    """Notice 2022-6 sec. 3.02(c): rate <= greater of 5% and 120% of the mid-term rate.
    5.5% with a 4.00% mid-term rate (cap 5%): rejected. With 5.00% (cap 6%): allowed."""
    with pytest.raises(ValueError, match="above"):
        sepp_payment(
            _sepp(SeppMethod.FIXED_AMORTIZATION, interest_rate=D("0.055")),
            2026,
            D(500000),
            SEPP_BORN,
            rules,
        )
    ok = _sepp(
        SeppMethod.FIXED_AMORTIZATION, interest_rate=D("0.055"), federal_midterm_rate=D("0.05")
    )
    assert sepp_payment(ok, 2026, D(500000), SEPP_BORN, rules).scheduled > 0


def test_sepp_annuitization_blocked_until_mortality_verified(rules: TaxRules) -> None:
    with pytest.raises(RulesBlockedError, match="mortality_rates"):
        sepp_payment(_sepp(SeppMethod.FIXED_ANNUITIZATION), 2026, D(500000), SEPP_BORN, rules)


def test_sepp_annuity_factor_formula() -> None:
    """Annuity due, hand calc on a made-up two-age table (not IRS data): q50 = 0.5, q51 = 1.
    At 0%: factor = 1 (paid at 50) + 0.5 (survive to 51) = 1.5. At 10%: 1 + 0.5 / 1.1 =
    1.454545..."""
    from planner_engine.accounts.sepp import annuity_factor

    table = {50: D("0.5"), 51: D(1)}
    assert annuity_factor(50, D(0), table) == D("1.5")
    assert annuity_factor(50, D("0.1"), table).quantize(D("0.000001")) == D("1.454545")


def test_sepp_payment_exempt_then_modification_recaptured(rules: TaxRules) -> None:
    """72(t)(4), Notice 2022-6 sec. 2.04: year 1 (2026) the scheduled 27,588.49 is penalty-free
    under the SEPP exception. Year 2 (2027 rules projected at 0% inflation) the owner also takes
    an extra $5,000 strategy withdrawal before the lock-in ends: a modification. Recapture = 10% x
    27,588.49 = 2,758.85 (deferral interest not modelled), and 2027's own distributions lose the
    exception: 2,758.85 + 500.00 = 3,258.85. On the return (whole dollars): Form 5329 line 3
    32,588 -> line 4 3,259, plus recapture 2,759."""
    from planner_engine.rules import project_rules

    ira = TraditionalIra(id="ira", balance=D(500000))
    hh = single(SEPP_BORN)
    plan = _sepp(SeppMethod.FIXED_AMORTIZATION)
    y1 = step_year(
        YearInput(year=2026, household=hh, accounts=(ira, CashAccount(id="c")), sepp_plans=(plan,)),
        rules,
        NO_GROWTH,
    )
    (w,) = [w for w in y1.withdrawals if w.purpose == "sepp"]
    assert w.amount == D("27588.49") and w.additional_tax == 0
    assert w.exception and w.exception.startswith("substantially equal")
    (state,) = y1.sepp_plans
    assert state.payments_excepted == D("27588.49") and state.active

    r27 = project_rules(rules, 2027, D(0))
    y2 = step_year(
        YearInput(
            year=2027,
            household=hh,
            accounts=y1.accounts,
            sepp_plans=y1.sepp_plans,
            strategy_withdrawals=(WithdrawalRequest(account_id="ira", amount=D(5000)),),
        ),
        r27,
        NO_GROWTH,
    )
    (outcome,) = y2.sepp_outcomes
    assert outcome.modified and outcome.recapture_tax == D("2758.85")
    lines = {(p.kind, p.tax) for p in y2.penalties}
    assert ("sepp_recapture", D("2758.85")) in lines
    assert sum(p.tax for p in y2.penalties if p.kind == "early_distribution") == D("3258.85")
    assert y2.tax.additional_tax_on_early_distributions == D(3259) + D(2759)


def test_sepp_switch_to_rmd_is_not_a_modification(rules: TaxRules) -> None:
    """Notice 2022-6 sec. 3.03(b): one switch from a fixed method to the RMD method is allowed.
    Switched in 2026: the RMD method payment 10,309.28 is the schedule, so taking it is no
    modification."""
    plan = _sepp(SeppMethod.FIXED_AMORTIZATION, switched_to_rmd_year=2026)
    res = step_year(
        YearInput(
            year=2026,
            household=single(SEPP_BORN),
            accounts=(TraditionalIra(id="ira", balance=D(500000)), CashAccount(id="c")),
            sepp_plans=(plan,),
        ),
        rules,
        NO_GROWTH,
    )
    (outcome,) = res.sepp_outcomes
    assert not outcome.modified
    assert [w.amount for w in res.withdrawals if w.purpose == "sepp"] == [D("10309.28")]


# --- contributions ----------------------------------------------------------------------------


def test_contribution_limits_2026(rules: TaxRules) -> None:
    """Notice 2025-67 (2026): 402(g) $24,500; catch-up ages 60-63 $11,250 -> limit $35,750 at 61.
    Prior-year FICA wages $200,000 > $150,000: the catch-up must be Roth (414(v)(7)).
    Request 40,000 at a 0% Roth election: 35,750 accepted, 24,500 pre-tax, 11,250 Roth; 4,250
    excess. 415(c) $72,000 less the non-catch-up 24,500 = 47,500 room: employer 10,000 fits,
    after-tax capped at 37,500 of the 45,000 asked.
    IRA: $7,500 + $1,100 catch-up = $8,600 at 61."""
    born = date(1965, 5, 1)  # 61 at 2026-12-31
    plan = EmployerPlan(id="k", features=PlanFeatures(allows_after_tax=True))
    roth = RothIra(id="r")
    accounts, recs = apply_contributions(
        [plan, roth],
        [
            ContributionInput(
                account_id="k", employee_deferral=D(40000), employer=D(10000), after_tax=D(45000)
            ),
            ContributionInput(account_id="r", amount=D(10000)),
        ],
        2026,
        {"taxpayer": Contributor(born, D(300000), prior_year_fica_wages=D(200000))},
        FilingStatus.SINGLE,
        rules,
    )
    k, r = recs
    assert (k.pre_tax, k.roth, k.after_tax, k.employer_pre_tax) == (
        D(24500),
        D(11250),
        D(37500),
        D(10000),
    )
    assert k.wage_exclusion == D(24500) and k.excess == D(40000 + 10000 + 45000) - k.accepted
    assert r.accepted == D(8600) and r.excess == D(1400)
    new_plan, new_roth = accounts
    assert isinstance(new_plan, EmployerPlan) and new_plan.roth_first_contribution_year == 2026
    assert isinstance(new_roth, RothIra) and new_roth.first_contribution_year == 2026
