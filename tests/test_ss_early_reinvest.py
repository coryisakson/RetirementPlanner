"""Claim Social Security at 62 and reinvest the net benefit in its own account (schema 16, 17).

The benefit goes to the projection's ring-fenced taxable account `ss-reinvest`, never to the
plan's own brokerage account (`brk` here); the ring-fence and last-resort rules are in
test_ss_reinvest_account.py.

Synthetic couple only. Rules: the 2026 tables carried forward at 0% inflation, so every year's
brackets, the benefit index and the earnings-test amounts equal 2026's. Growth is zero except in
the compounding test.

Taxpayer born 1964-07-02, PIA 3,000, saved claim age 67. Spouse born 1965-03-02, PIA 1,500, saved
claim age 70. Both have FRA 67y0m and turn 62 on the 1st of a month (age reached the day before
the birthday), so benefits start that month, 60 months before FRA: the reduction is 5/9 of 1% x 36
months = 20% plus 5/12 of 1% x 24 months = 10%, so 70% of the PIA is paid: 2,100 and 1,050 a month,
25,200 and 12,600 a year. The projection starts in 2028, so every year pays twelve months.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import ValidationError

from planner_engine.accounts import CashAccount, TaxableAccount, TraditionalIra
from planner_engine.accounts.ages import tax_age_end_of_year
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PensionPlan,
    PersonPlan,
    ProjectionResult,
    Scenario,
    SocialSecurityPlan,
    SpendingPlan,
    YearRow,
    benefit_for_year,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.tax import Person, TaxInput, compute_federal_tax
from premium_off import premiums_excluded

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
FLAT = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
TP_BORN = date(1964, 7, 2)
SP_BORN = date(1965, 3, 2)
START = 2028
SS = "ss-reinvest"


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def household(
    *,
    on: bool = True,
    cash: int = 300000,
    pension: int = 0,
    wages: int = 0,
    spending: int = 50000,
    returns: dict[str, Decimal] | None = None,
    years: int = 4,
) -> Scenario:
    accounts = (
        AccountPlan(account=CashAccount(id="cash", balance=D(cash)), asset_mix={"bonds": D(1)}),
        AccountPlan(
            account=TaxableAccount(id="brk", balance=D(100000), cost_basis=D(100000)),
            asset_mix={"stocks": D(1)},
        ),
        AccountPlan(account=TraditionalIra(id="ira", balance=D(400000)), asset_mix={"bonds": D(1)}),
    )
    return Scenario(
        start_year=START,
        end_year=START + years - 1,
        filing_status=FilingStatus.MFJ,
        taxpayer=PersonPlan(
            birth_date=TP_BORN,
            wages=D(wages),
            social_security=SocialSecurityPlan(pia_monthly=D(3000), claim_age_years=67),
            pension=PensionPlan(annual=D(pension), start_year=START) if pension else None,
        ),
        spouse=PersonPlan(
            birth_date=SP_BORN,
            social_security=SocialSecurityPlan(pia_monthly=D(1500), claim_age_years=70),
        ),
        accounts=accounts,
        spending=SpendingPlan(annual=D(spending), indexed=False),
        assumptions=Assumptions(inflation=D(0), returns=returns or dict(FLAT)),
        ss_claim_early_reinvest=on,
    )


def reinvest_lines(row: YearRow) -> dict[str, Decimal]:
    (entry,) = [t for t in row.trace if t.step == "ss_reinvest"]
    return dict(entry.lines)


def at62(rules: list[TaxRules], owner: str, pia: int, born: date) -> Decimal:
    return benefit_for_year(
        owner,
        START,
        START,
        D(0),
        birth_date=born,
        pia_monthly=D(pia),
        claim_years=62,
        claim_months=0,
        current_monthly_benefit=None,
        rules=rules[0],
    ).annual


def tax_on(year: int, *, pension: int, ss: Decimal) -> Decimal:
    """Federal tax on a joint return with only a pension and Social Security (the repo's tax
    function on hand-entered facts: no wages, withdrawals from cash and basis are not income)."""
    rules = load_rules_file(ROOT / "rules" / "2026.yaml")
    ages = (tax_age_end_of_year(TP_BORN, year), tax_age_end_of_year(SP_BORN, year))
    return compute_federal_tax(
        TaxInput(
            filing_status=FilingStatus.MFJ,
            taxpayer=Person(age=ages[0]),
            spouse=Person(age=ages[1]),
            retirement_distributions=D(pension),
            social_security_benefits=ss,
        ),
        rules,
    ).total_tax


def test_claim_age_is_62_and_saved_inputs_are_untouched(rules: list[TaxRules]) -> None:
    s = household()
    on = project(s, rules)
    row = on.rows[0]
    expected = at62(rules, "taxpayer", 3000, TP_BORN) + at62(rules, "spouse", 1500, SP_BORN)
    assert expected == D("37800.00")
    assert row.income.social_security == expected
    assert on.summary.social_security_start == {"taxpayer": START, "spouse": START}
    assert (
        s.taxpayer.social_security is not None and s.taxpayer.social_security.claim_age_years == 67
    )
    assert s.spouse is not None and s.spouse.social_security is not None
    assert s.spouse.social_security.claim_age_years == 70
    off = project(household(on=False), rules)
    assert off.rows[0].income.social_security == 0  # saved ages 67 and 70: nothing yet
    assert not [t for t in off.rows[0].trace if t.step == "ss_reinvest"]


def test_retired_household_reinvests_the_whole_benefit_when_it_causes_no_tax(
    rules: list[TaxRules],
) -> None:
    """No other income: provisional income is half the benefit (18,900), under the 32,000 MFJ base
    amount, so none of it is taxable and the benefit causes no tax. Spending (50,000) comes from
    cash; the reinvestment account gains the whole 37,800 every year; the brokerage is untouched."""
    for charged in (False, True):
        if charged:
            result = project(household(), rules)
        else:
            with premiums_excluded():  # the numbers before premiums were charged (schema 26)
                result = project(household(), rules)
        assert [r.federal_tax for r in result.rows] == [D(0)] * 4
        cash = D(300000)
        reinvested = D(0)
        paid = D(0)
        for row in result.rows:
            lines = reinvest_lines(row)
            assert lines["gross_benefit"] == D("37800.00")
            assert lines["earnings_test_withheld"] == 0
            assert lines["tax_caused"] == 0
            assert lines["net_reinvested"] == D("37800.00")
            # Charged: Medicare Part B (and any ACA premium) also comes out of cash.
            cash -= D(50000) + row.health_premiums.computed
            paid += row.health_premiums.computed
            reinvested += D("37800.00")
            assert row.end_balances["cash"] == cash
            assert row.end_balances["brk"] == D(100000)
            assert row.end_balances[SS] == reinvested
            assert row.end_balances["ira"] == D(400000)
            assert row.shortfall == 0
            assert all(w.account_id == "cash" for w in row.withdrawals)
        assert (paid > 0) == charged


def test_trace_lines_add_up_and_85_percent_taxability_reduces_the_deposit(
    rules: list[TaxRules],
) -> None:
    """A 60,000 pension plus the 37,800 benefit: provisional income 60,000 + 18,900 = 78,900.
    Pub. 915 worksheet: 6,000 (half the 12,000 between the 32,000 and 44,000 MFJ base amounts) +
    85% of 34,900 = 35,665, capped at 85% of the benefit = 32,130, so 85% of the benefit counts.
    The benefit causes tax(with) - tax(without), computed with the repo's tax function; the
    household pays it out of the benefit, so withdrawals cover only spending + tax(without) -
    pension."""
    pension = 60000
    ss = D("37800.00")
    result = project(household(pension=pension, spending=90000), rules)
    with_ss = tax_on(START, pension=pension, ss=ss)
    without = tax_on(START, pension=pension, ss=D(0))
    caused = with_ss - without
    assert caused > 0
    row = result.rows[0]
    assert row.income.taxable_social_security == D("32130.00")
    assert row.federal_tax == with_ss
    lines = reinvest_lines(row)
    assert lines["tax_caused"] == caused
    assert lines["net_reinvested"] == ss - caused < ss
    assert (
        lines["gross_benefit"] - lines["earnings_test_withheld"] - lines["tax_caused"]
        == (lines["net_reinvested"])
    )
    # Cash pays spending plus the tax without the benefit, less the pension.
    assert row.start_balances["cash"] - row.end_balances["cash"] == D(90000) + without - D(pension)
    assert row.end_balances[SS] - row.start_balances[SS] == ss - caused
    assert row.end_balances["brk"] == row.start_balances["brk"]
    assert row.shortfall == 0


def test_earnings_test_withholds_while_working_and_nothing_when_retired(
    rules: list[TaxRules],
) -> None:
    """Taxpayer (FRA 67, age 63-64) earns 50,000 a year: (50,000 - 24,480) / 2 = 12,760 of the
    25,200 benefit is withheld (1:2 rule). The spouse has no wages."""
    working = project(household(wages=50000), rules)
    row = working.rows[0]
    lines = reinvest_lines(row)
    assert lines["gross_benefit"] == D("37800.00")
    assert lines["earnings_test_withheld"] == D("12760.00")
    assert row.income.social_security == D("37800.00") - D("12760.00")
    assert lines["net_reinvested"] == (
        lines["gross_benefit"] - lines["earnings_test_withheld"] - lines["tax_caused"]
    )
    assert any(t.step == "earnings_test_taxpayer" for t in row.trace)
    retired = project(household(), rules)
    assert reinvest_lines(retired.rows[0])["earnings_test_withheld"] == 0


def test_reinvestment_account_compounds_the_deposit_stream(rules: list[TaxRules]) -> None:
    """Stocks return 5% as unrealized appreciation (no yield: no tax on growth); the other
    accounts return 0; the reinvestment account mirrors the brokerage's all-stock mix. Each
    year's deposit lands at year end, after that year's growth, so the balance after N years =
    B0 (1 + r)^N + sum over k = 1..N of d_k (1 + r)^(N - k), with B0 = 0."""
    r = D("0.05")
    result = project(household(returns={**FLAT, "stocks": r}), rules)
    n = len(result.rows)
    expected = D(0)
    for k, row in enumerate(result.rows, start=1):
        expected += reinvest_lines(row)["net_reinvested"] * (1 + r) ** (n - k)
    assert abs(result.rows[-1].end_balances[SS] - expected) <= 1
    assert result.rows[-1].end_balances[SS] > D("37800.00") * n


def test_flag_off_is_the_same_as_absent_and_validation(rules: list[TaxRules]) -> None:
    assert project(household(on=False), rules) == project(
        Scenario.model_validate(
            {
                k: v
                for k, v in household(on=False).model_dump(mode="json").items()
                if k != "ss_claim_early_reinvest"
            }
        ),
        rules,
    )
    with pytest.raises(ValidationError, match="cannot both"):
        household().model_copy(update={"never_claim_social_security": True}).model_validate(
            {
                **household().model_dump(mode="json"),
                "never_claim_social_security": True,
            }
        )
    # The ring-fenced account removed the need for a brokerage or cash account in the plan.
    only_ira = household().model_dump(mode="json")
    only_ira["accounts"] = [
        a for a in only_ira["accounts"] if a["account"]["kind"] == "traditional_ira"
    ]
    scenario = Scenario.model_validate(only_ira)
    assert project(scenario, rules).rows[0].end_balances[SS] > 0


def total(result: ProjectionResult) -> Decimal:
    return result.rows[-1].end_total


def test_reinvesting_beats_nothing_only_through_the_engine_not_by_creating_money(
    rules: list[TaxRules],
) -> None:
    """Sanity: with zero growth and no tax the household's total after four years differs from
    the baseline only by the benefits each case was paid (62-reduced benefits for four years vs
    the saved claim ages: the taxpayer's 67 starts in 2031)."""
    on = project(household(), rules)
    off = project(household(on=False), rules)
    paid_on = sum(r.income.social_security for r in on.rows)
    paid_off = sum(r.income.social_security for r in off.rows)
    assert (paid_on, paid_off) == (D("151200.00"), D("18000.00"))
    assert total(on) - total(off) == paid_on - paid_off


def test_survivor_years_reinvest_the_benefit_actually_paid(rules: list[TaxRules]) -> None:
    """The taxpayer dies at the end of 2029; the spouse then receives the larger of their own
    benefit and the survivor benefit (existing rules, using the taxpayer's claim at 62), and that
    is what is reinvested."""
    s = household(years=6)
    s = s.model_copy(update={"taxpayer": s.taxpayer.model_copy(update={"death_year": 2029})})
    result = project(s, rules)
    after = result.rows[2]  # 2030
    assert after.year == 2030 and after.survivor_benefit > 0
    lines = reinvest_lines(after)
    assert lines["gross_benefit"] == after.income.social_security
    assert lines["net_reinvested"] == lines["gross_benefit"] - lines["tax_caused"]
    assert after.end_balances[SS] - after.start_balances[SS] == lines["net_reinvested"]


def claims_at_62(s: Scenario) -> Scenario:
    """The same household with its saved claim ages set to 62 (flag off: the benefit is spent)."""
    people = {}
    for who in ("taxpayer", "spouse"):
        person = getattr(s, who)
        plan = person.social_security
        people[who] = person.model_copy(
            update={"social_security": plan.model_copy(update={"claim_age_years": 62})}
        )
    return s.model_copy(update=people)


@pytest.mark.parametrize(("pension", "spending"), [(0, 50000), (60000, 90000)])
def test_money_is_conserved_against_claiming_at_62_and_spending(
    rules: list[TaxRules], pension: int, spending: int
) -> None:
    """Zero growth: reinvesting only moves where the money sits. The household that claims at 62
    and spends the benefit ends with the same total and pays the same federal tax, with or without
    tax caused by the benefit (so the tax paid out of the benefit is neither lost nor counted
    twice)."""
    both = {"reinvest_surplus": True, "reinvest_surplus_to": "cash"}
    on = project(
        household(pension=pension, spending=spending).model_copy(update=both),
        rules,
    )
    # The surplus is spent unless reinvested (S1b): the spending household reinvests it in
    # cash (where it used to land), so the comparison is only about where the benefit sits.
    off = project(
        claims_at_62(household(on=False, pension=pension, spending=spending)).model_copy(
            update=both
        ),
        rules,
    )
    assert [r.income.social_security for r in on.rows] == [
        r.income.social_security for r in off.rows
    ]
    assert on.summary.lifetime_federal_tax == off.summary.lifetime_federal_tax
    assert on.rows[-1].end_total == off.rows[-1].end_total
    assert on.rows[-1].end_balances[SS] > 0
    assert on.rows[-1].end_balances["brk"] == off.rows[-1].end_balances["brk"]
