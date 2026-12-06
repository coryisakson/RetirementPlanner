"""Step 11 inheritance: golden hand calculations for each layer.

Sources: the 10-year rule, the annual-RMD requirement and eligible designated beneficiaries
(Treas. Reg. 1.401(a)(9)-3(c)(3), -4(e), -5(d)-(e), T.D. 10001; Pub. 590-B ch. 1 "What if You
Inherit an IRA?"); the Single Life Table (1.401(a)(9)-9(b), Pub. 590-B Table I: age 30 = 55.3,
41 = 44.8, 60 = 27.1, 80 = 11.2); Roth IRAs as if the owner died before the required beginning
date (1.408A-6 Q&A-14(b)); estate tax IRC 2001(c) rate table and the 2026 basic exclusion of
$15,000,000 (IRS "What's new - Estate and gift tax"; IRC 2010(c)(3)); step-up IRC 1014(a)(1);
German ErbStG 15(1), 16(1), 17(1), 19(1); widow(er)'s benefits 20 CFR 404.338, 404.409(b),
404.410(c)(1).

Heir tax uses the 2026 rules carried forward at 0% inflation, so every year has the 2026 values:
single standard deduction $16,100; 10% to $12,400, then 12% to $50,400; Tax Table midpoints
below $100,000.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import Account, Hsa, RothIra, TaxableAccount, TraditionalIra
from planner_engine.inheritance import DeathEvent, EstateContext, EstatePlan, Heir, death_event
from planner_engine.inheritance.estate_tax import federal_estate_tax, tentative_tax
from planner_engine.inheritance.local import local_inheritance_tax
from planner_engine.inheritance.schedule import HeirTax, inherited_schedule, payout_plan
from planner_engine.locations import load_location_dir
from planner_engine.projection.run import RuleBook
from planner_engine.projection.social_security import survivor_benefit_for_year
from planner_engine.rules import RulesBlockedError, TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
SEEDS = {p.id: p for p in load_location_dir(ROOT / "rules" / "locations")}


@pytest.fixture(scope="module")
def r2026() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


@pytest.fixture(scope="module")
def book(r2026: TaxRules) -> RuleBook:
    return RuleBook([r2026], D(0))  # later years = the 2026 values


KID = Heir(id="kid", name="Kid", relationship="child", birth_date=date(1995, 1, 1))


# --- 10-year rule --------------------------------------------------------------------------------


def test_ten_year_rule_without_annual_rmd(r2026: TaxRules) -> None:
    """Owner born 1960-06-01 (applicable age 75, first RMD year 2035) dies in 2030: before the
    required beginning date. A child born 1995 (35, not an EDB) takes $100,000 growing 5%.
    -3(c)(3): empty by the end of 2040 (year of the 10th anniversary); no yearly RMD.

    Back-loaded: nothing 2031-2039, then all of it in 2040:
      100,000 x 1.05^9 with cents each year: 105,000; 110,250; 115,762.50; 121,550.63;
      127,628.16; 134,009.57; 140,710.05; 147,745.55; 155,132.83.
    Even: 1/10, 1/9, ... of what is left, so each year is 10,000 x 1.05^(t-1)."""
    plan = payout_plan(KID, "pretax", 2030, date(1960, 6, 1), False, r2026)
    assert (plan.rule, plan.first_year, plan.last_year) == ("ten_year", 2031, 2040)
    run, _ = inherited_schedule(
        plan=plan,
        value=D(100000),
        taxable_share=D(0),
        growth=D("0.05"),
        heir_tax=None,
        policy="back_loaded",
    )
    assert [y.distribution for y in run.years] == [D(0)] * 9 + [D("155132.83")]
    assert all(y.required == 0 for y in run.years[:9])

    def even(t: int, year: int, balance: Decimal, required: Decimal) -> Decimal:
        return balance / (2040 - year + 1)

    from planner_engine.inheritance.schedule import _simulate

    run = _simulate("even", plan, D(100000), D(1), D("0.05"), None, even)
    assert [y.distribution for y in run.years[:3]] == [D("10000.00"), D("10500.00"), D("11025.00")]
    assert run.years[-1].year == 2040 and run.years[-1].distribution == D("15513.28")


def test_ten_year_rule_with_annual_rmd_after_rbd(r2026: TaxRules) -> None:
    """Owner born 1950-03-01 (applicable age 72, first RMD year 2022, RBD 2023-04-01) dies in
    2030 at 80: after the RBD, so RMDs are due 2031-2039 (-5(d)(1)) and the rest in 2040.
    Denominator: the greater of the heir's life expectancy (born 1990-01-15, 41 in 2031: 44.8,
    less 1 a year) and the owner's (80 in 2030: 11.2, less 1 a year from 2031: 10.2).
    $100,000 at 0% growth, back-loaded (RMDs only):
      2031: 100,000 / 44.8 = 2,232.142.. -> 2,232.15 (rounded up)
      2032: 97,767.85 / 43.8 = 2,232.142.. -> 2,232.15
      2033: 95,535.70 / 42.8 = 2,232.142.. -> 2,232.15
      ... 2040: everything left = 100,000 - 9 x 2,232.15 = 79,910.65."""
    heir = Heir(id="h", relationship="child", birth_date=date(1990, 1, 15))
    plan = payout_plan(heir, "pretax", 2030, date(1950, 3, 1), True, r2026)
    assert plan.rule == "ten_year_annual_rmd" and plan.last_year == 2040
    assert plan.heir_divisor == D("44.8") and plan.owner_divisor == D("10.2")
    run, _ = inherited_schedule(
        plan=plan,
        value=D(100000),
        taxable_share=D(0),
        growth=D(0),
        heir_tax=None,
        policy="back_loaded",
    )
    assert [y.divisor for y in run.years[:3]] == [D("44.8"), D("43.8"), D("42.8")]
    assert [y.required for y in run.years[:9]] == [D("2232.15")] * 9
    assert run.years[-1].year == 2040 and run.years[-1].distribution == D("79910.65")
    assert sum(y.distribution for y in run.years) == D(100000)


def test_heir_tax_on_an_even_ten_year_schedule(r2026: TaxRules, book: RuleBook) -> None:
    """$100,000 pre-tax at 0% growth, even: $10,000 a year 2031-2040. Heir single with $50,000
    wages: taxable 33,900 (row 33,900-33,950, mid 33,925: 1,240 + 12% x 21,525 = 3,823); with
    $10,000 more 43,900 (mid 43,925: 1,240 + 12% x 31,525 = 5,023). Extra tax 1,200 a year,
    12,000 in all (no discounting at 0%); the heir nets 88,000."""
    heir = Heir(id="h", relationship="child", birth_date=date(1990, 1, 15), income=D(50000))
    plan = payout_plan(heir, "pretax", 2030, date(1960, 6, 1), False, r2026)
    tax = HeirTax(heir, book.for_year, D(0), 2026)
    run, cands = inherited_schedule(
        plan=plan, value=D(100000), taxable_share=D(1), growth=D(0), heir_tax=tax, policy="even"
    )
    assert [y.distribution for y in run.years] == [D("10000.00")] * 10
    assert [y.heir_tax for y in run.years] == [D(1200)] * 10
    assert run.tax == D(12000) and cands == {"even": D(12000)}
    # Back-loaded puts $100,000 into one year (22% and 24% brackets): more tax.
    back, _ = inherited_schedule(
        plan=plan,
        value=D(100000),
        taxable_share=D(1),
        growth=D(0),
        heir_tax=tax,
        policy="back_loaded",
    )
    assert back.tax > run.tax
    best, all_runs = inherited_schedule(
        plan=plan,
        value=D(100000),
        taxable_share=D(1),
        growth=D(0),
        heir_tax=tax,
        policy="tax_minimizing",
    )
    assert best.tax == min(all_runs.values()) and best.tax <= run.tax


def test_eligible_designated_beneficiaries(r2026: TaxRules) -> None:
    """-4(e)(1): not more than 10 years younger -> life expectancy; a minor child -> life
    expectancy to 21 (-4(e)(3)), then everything by the 10th anniversary (-5(e)(4))."""
    owner = date(1960, 6, 1)
    sibling = Heir(id="sib", relationship="sibling", birth_date=date(1966, 1, 1))
    assert payout_plan(sibling, "pretax", 2030, owner, False, r2026).rule == "life_expectancy"
    eleven = Heir(id="x", relationship="sibling", birth_date=date(1971, 6, 2))
    assert payout_plan(eleven, "pretax", 2030, owner, False, r2026).rule == "ten_year"
    minor = Heir(id="m", relationship="child", birth_date=date(2015, 3, 1))
    p = payout_plan(minor, "pretax", 2030, owner, False, r2026)
    assert p.rule == "minor_then_ten_year" and p.last_year == 2036 + 10
    grandchild = Heir(id="g", relationship="grandchild", birth_date=date(2015, 3, 1))
    assert payout_plan(grandchild, "pretax", 2030, owner, False, r2026).rule == "ten_year"
    ill = Heir(id="i", birth_date=date(1995, 1, 1), disabled_or_chronically_ill=True)
    assert payout_plan(ill, "pretax", 2030, owner, False, r2026).rule == "life_expectancy"


# --- account kinds -------------------------------------------------------------------------------


def _ctx(
    estate: EstatePlan, book: RuleBook, rates: dict[str, Decimal] | None = None
) -> EstateContext:
    return EstateContext(
        estate=estate,
        births={"taxpayer": date(1960, 6, 1), "spouse": date(1962, 1, 10)},
        names={},
        rates=rates or {},
        rules_for=book.for_year,
        inflation=D(0),
        start_year=2026,
    )


def test_roth_and_step_up_reach_the_heir_tax_free(book: RuleBook) -> None:
    """A Roth IRA ($300,000) passes tax-free under the 10-year rule with no yearly RMD; a taxable
    account ($500,000, basis $200,000) passes with its basis stepped up: the $300,000 gain is
    never taxed (IRC 1014(a)(1))."""
    estate = EstatePlan(heirs=(KID,))
    accounts = [
        RothIra(
            id="roth", contributions=D(100000), earnings=D(200000), first_contribution_year=2000
        ),
        TaxableAccount(id="brk", balance=D(500000), cost_basis=D(200000)),
    ]
    event, to_spouse = death_event(
        _ctx(estate, book),
        year=2030,
        decedents=("taxpayer",),
        survivor=None,
        accounts=accounts,
        home_value=D(0),
        debts=D(0),
        profile=None,
        usd_per_unit=D(1),
        dsue=D(0),
    )
    assert to_spouse == []
    (heir,) = event.heirs
    by_kind = {a.kind: a for a in heir.accounts}
    assert by_kind["roth"].rule == "ten_year" and by_kind["roth"].income_tax == 0
    assert all(y.required == 0 for y in by_kind["roth"].schedule[:-1])
    assert by_kind["taxable"].basis_step_up == D(300000) and by_kind["taxable"].income_tax == 0
    assert heir.net == heir.received == D(800000)


def test_spouse_default_beneficiary_and_heir_designation(book: RuleBook) -> None:
    """First death: by default everything goes to the spouse (marital deduction, no estate tax);
    a designation can send an IRA to a child instead, which leaves the household."""
    from planner_engine.inheritance import BeneficiaryShare, Designation

    ira = TraditionalIra(id="ira", balance=D(400000))
    estate = EstatePlan(heirs=(KID,))
    event, to_spouse = death_event(
        _ctx(estate, book),
        year=2030,
        decedents=("taxpayer",),
        survivor="spouse",
        accounts=[ira],
        home_value=D(0),
        debts=D(0),
        profile=None,
        usd_per_unit=D(1),
        dsue=D(0),
    )
    assert to_spouse == [ira] and event.to_spouse == D(400000) and event.heirs == ()
    assert event.estate_taxes["taxpayer"].marital_deduction == D(400000)
    split = estate.model_copy(
        update={
            "designations": (
                Designation(
                    account_id="ira",
                    primary=(
                        BeneficiaryShare(beneficiary="spouse", share=D("0.75")),
                        BeneficiaryShare(beneficiary="kid", share=D("0.25")),
                    ),
                ),
            )
        }
    )
    event, to_spouse = death_event(
        _ctx(split, book),
        year=2030,
        decedents=("taxpayer",),
        survivor="spouse",
        accounts=[ira],
        home_value=D(0),
        debts=D(0),
        profile=None,
        usd_per_unit=D(1),
        dsue=D(0),
    )
    assert [a.total for a in to_spouse] == [D(300000)]
    assert event.heirs[0].received == D(100000)


def _hsa_death(
    book: RuleBook, estate: EstatePlan, survivor: str | None
) -> tuple[DeathEvent, list[Account]]:
    return death_event(
        _ctx(estate, book),
        year=2030,
        decedents=("taxpayer",),
        survivor=survivor,
        accounts=[Hsa(id="hsa", balance=D(60000))],
        home_value=D(0),
        debts=D(0),
        profile=None,
        usd_per_unit=D(1),
        dsue=D(0),
    )


def test_hsa_to_the_spouse_stays_an_hsa_with_no_income_tax(book: RuleBook) -> None:
    """IRC 223(f)(8)(A) / Pub. 969: an HSA whose designated beneficiary is the spouse becomes the
    spouse's HSA; nothing is income, so the heirs get nothing and no income tax is charged."""
    event, to_spouse = _hsa_death(book, EstatePlan(heirs=(KID,)), "spouse")
    assert [(a.kind, a.total) for a in to_spouse] == [("hsa", D(60000))]
    assert event.heirs == () and event.to_spouse == D(60000)


def test_hsa_to_a_non_spouse_is_the_heirs_income_in_the_death_year(book: RuleBook) -> None:
    """IRC 223(f)(8)(B): to anyone else the account stops being an HSA and its fair market value
    is the beneficiary's income for the year of death (the Pub. 969 medical-expense offset is not
    modelled, so the whole value is taxed)."""
    from planner_engine.inheritance import BeneficiaryShare, Designation

    estate = EstatePlan(
        heirs=(KID,),
        designations=(
            Designation(
                account_id="hsa", primary=(BeneficiaryShare(beneficiary="kid", share=D(1)),)
            ),
        ),
    )
    event, to_spouse = _hsa_death(book, estate, "spouse")
    assert to_spouse == []
    (heir,) = event.heirs
    (acct,) = heir.accounts
    assert acct.kind == "hsa" and acct.rule == "income_now" and acct.value == D(60000)
    assert acct.income_tax > 0 and acct.after_tax == D(60000) - acct.income_tax


# --- estate tax ----------------------------------------------------------------------------------


def test_estate_tax_over_the_exclusion(r2026: TaxRules) -> None:
    """2026, single decedent, $20,000,000 estate, no deductions (IRC 2001(c), 2010(c)):
    tentative tax on 20,000,000 = 345,800 + 40% x 19,000,000 = 7,945,800
    credit = tentative tax on 15,000,000 = 345,800 + 40% x 14,000,000 = 5,945,800
    estate tax = 2,000,000 (40% of the 5,000,000 over the exclusion)."""
    sched = r2026.federal.estate_tax.rate_schedule.value
    assert sched is not None
    assert tentative_tax(D(1000000), sched) == D(345800)  # the 2001(c) "$345,800" row
    assert tentative_tax(D(10000), sched) == D(1800)
    r = federal_estate_tax(r2026, gross_estate=D(20000000))
    assert (r.tentative_tax, r.credit, r.tax) == (D(7945800), D(5945800), D(2000000))
    assert r.unused_exclusion == 0
    # Portability: a first spouse's unused $5,000,000 covers the excess.
    assert federal_estate_tax(r2026, gross_estate=D(20000000), dsue=D(5000000)).tax == 0
    # Marital deduction: what passes to the spouse is not taxed; the unused exclusion is kept.
    m = federal_estate_tax(r2026, gross_estate=D(20000000), marital_deduction=D(20000000))
    assert m.tax == 0 and m.unused_exclusion == D(15000000)
    # Boundary at the exclusion: $1 over is taxed at 40%.
    assert federal_estate_tax(r2026, gross_estate=D(15000000)).tax == 0
    assert federal_estate_tax(r2026, gross_estate=D(15000001)).tax == D("0.40")


# --- location inheritance tax --------------------------------------------------------------------


def test_german_erbschaftsteuer_whole_amount_rate() -> None:
    """ErbStG: a child (Steuerklasse I, 400,000 allowance) receiving 1,000,000 EUR: taxable
    600,000, in the band "bis einschliesslich 600 000" -> 15% of the whole: 90,000.
    The spouse: 1,000,000 - 500,000 - 256,000 (Versorgungsfreibetrag) = 244,000 -> 11%: 26,840.
    Band edge: 75,000 taxable -> 7% (5,250); 75,001 -> 11% (8,250.11)."""
    de = SEEDS["de-stuttgart"]
    line = local_inheritance_tax(de, 2030, "kid", "child", D(1000000), D(1))
    assert line is not None and (line.taxable_local, line.rate, line.tax) == (
        D(600000),
        D("0.15"),
        D(90000),
    )
    spouse = local_inheritance_tax(de, 2030, "spouse", "spouse", D(1000000), D(1))
    assert spouse is not None and (spouse.taxable_local, spouse.tax) == (D(244000), D(26840))
    at = local_inheritance_tax(de, 2030, "kid", "child", D(475000), D(1))
    over = local_inheritance_tax(de, 2030, "kid", "child", D(475001), D(1))
    assert at is not None and over is not None
    assert (at.tax, over.tax) == (D(5250), D("8250.11"))
    sib = local_inheritance_tax(de, 2030, "s", "sibling", D(120000), D(1))
    # 120,000 - 20,000 = 100,000, over 75,000: class II 20% of the whole.
    assert sib is not None and (sib.tax_class, sib.tax) == ("II", D(20000))
    # At FX 1.10 USD per EUR, 1,100,000 USD is 1,000,000 EUR: the same 90,000 EUR, 99,000 USD.
    fx = local_inheritance_tax(de, 2030, "kid", "child", D(1100000), D("1.10"))
    assert fx is not None and (fx.tax_local, fx.tax) == (D(90000), D(99000))


def test_italian_succession_tax_blocks_until_verified() -> None:
    with pytest.raises(RulesBlockedError) as err:
        local_inheritance_tax(SEEDS["it-sulmona"], 2030, "kid", "child", D(100), D(1))
    assert err.value.blocked[0].path == "location:it-sulmona.inheritance.bands"


def test_idaho_has_no_inheritance_tax() -> None:
    line = local_inheritance_tax(SEEDS["us-id-mccall"], 2030, "kid", "child", D(10**7), D(1))
    assert line is not None and line.tax == 0


# --- Social Security survivor benefit ------------------------------------------------------------


def _survivor(r: TaxRules, **kw: object) -> Decimal:
    args: dict[str, object] = {
        "deceased_birth_date": date(1962, 3, 10),
        "deceased_pia_monthly": D(3000),
        "deceased_claim_years": 67,
        "deceased_claim_months": 0,
        "deceased_current_monthly_benefit": None,
        "own_monthly": D(1000),
        "own_months": 12,
        "birth_date": date(1964, 7, 1),
        "death_year": 2040,
    }
    args.update(kw)
    year = int(args.pop("year", 2041))  # type: ignore[call-overload]
    return survivor_benefit_for_year("spouse", year, year, D(0), rules=r, **args).annual  # type: ignore[arg-type]


def test_survivor_benefit_404_338(r2026: TaxRules) -> None:
    """(a) Deceased claimed at FRA 67: the survivor (past FRA) gets the PIA, 3,000 a month, which
    is more than their own 1,000: 36,000 for 2041.
    (c) Deceased claimed at 62 (entitled April 2024, FRA March 2029: 59 months early, 36 x 5/9%
    + 23 x 5/12% = 29.583%: 2,112.50): limited to the larger of 2,112.50 and 82.5% x 3,000 =
    2,475: 29,700 a year.
    404.410(c)(1): a survivor born 1980-06-15 (widow(er) FRA 67, 404.409(b)) entitled at 60 in
    June 2040, 84 months before FRA: 84 x .285 / 84 = 28.5%: 3,000 x 0.715 = 2,145 a month for
    June-December (7 months): 15,015; no own benefit."""
    assert _survivor(r2026) == D(36000)
    assert _survivor(r2026, deceased_claim_years=62) == D(29700)
    young = _survivor(
        r2026,
        birth_date=date(1980, 6, 15),
        death_year=2039,
        year=2040,
        own_monthly=D(0),
        own_months=0,
    )
    assert young == D(15015)
    # Own benefit larger than the survivor benefit: the own benefit is kept.
    assert _survivor(r2026, own_monthly=D(3500)) == D(42000)
