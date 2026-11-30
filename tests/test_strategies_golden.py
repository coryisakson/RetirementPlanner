"""Step 9a golden tests: bracket fill, Roth conversion to an IRMAA tier, the 0% gains harvest, the
income waterfall of an RMD year and the RMD tax threshold. Hand calculations from the 2026 rules
(Rev. Proc. 2025-32; CMS 2026 IRMAA tiers; Pub. 915 Worksheet 1; Pub. 590-B Uniform Lifetime
Table), written out in each test. Tax below $100,000 uses the Tax Table row midpoint ($50 rows).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import CashAccount, RothIra, TaxableAccount, TraditionalIra
from planner_engine.cliffs.irmaa import tier_for
from planner_engine.cliffs.magi import irmaa_magi, magi_inputs
from planner_engine.markets.returns import FixedReturns
from planner_engine.projection import AccountPlan, PersonPlan, Scenario, SpendingPlan, project
from planner_engine.projection.models import SocialSecurityPlan
from planner_engine.projection.outlook import income_waterfall
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.step import (
    ConversionSpec,
    Household,
    PersonYear,
    YearInput,
    YearResult,
    step_year,
)
from planner_engine.strategies.ceilings import bracket_ceiling, irmaa_ceiling
from planner_engine.strategies.withdrawal_order import BracketFill

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
NO_GROWTH = FixedReturns()
BORN_62 = date(1964, 6, 1)  # 62 in 2026, past 59½


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def test_bracket_fill_year_hand_calc(rules: TaxRules) -> None:
    """Single, 62, IRA 400,000 and a brokerage account at cost (no gain), spending 60,000, bracket
    fill to the top of the 10% bracket.

    Room: ordinary taxable income may reach 12,400 (10% bracket top, single); the standard
    deduction is 16,100 (no 65+ addition, no senior deduction), so pre-tax W = 16,100 + 12,400 =
    28,500. Tax on taxable income 12,400: Tax Table row 12,400-12,450, midpoint 12,425:
    10% x 12,400 + 12% x 25 = 1,240 + 3 = 1,243.
    Gross-up: round 1 draws 60,000 (IRA 28,500 + brokerage 31,500), tax 1,243 is short, so
    round 2 draws 61,243: IRA 28,500, brokerage 32,743 (all basis: no gain, no tax). Done."""
    ceiling = bracket_ceiling("bracket_10", rules, FilingStatus.SINGLE)
    assert ceiling.limit == 12400
    res = step_year(
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.SINGLE, taxpayer=PersonYear(birth_date=BORN_62)
            ),
            accounts=(
                TraditionalIra(id="ira", balance=D(400000)),
                TaxableAccount(id="tax", balance=D(200000), cost_basis=D(200000)),
            ),
            spending=D(60000),
        ),
        rules,
        NO_GROWTH,
        BracketFill(ceiling),
    )
    assert res.pretax_room == D(28500)
    assert [(w.account_id, w.amount) for w in res.withdrawals] == [
        ("ira", D(28500)),
        ("tax", D(32743)),
    ]
    assert res.tax.taxable_income == 12400
    assert res.tax.total_tax == 1243
    assert res.shortfall == 0 and res.cash_flow.surplus == 0


def _conversion_year(rules: TaxRules, wages: Decimal) -> tuple[Decimal, Decimal]:
    """MFJ, both 62, the wages given, an IRA and cash for the tax; convert up to the last
    dollar under IRMAA tier 1. Returns (converted, IRMAA MAGI)."""
    ceiling = irmaa_ceiling(1, rules, FilingStatus.MFJ)
    res = step_year(
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.MFJ,
                taxpayer=PersonYear(birth_date=BORN_62, wages=wages),
                spouse=PersonYear(birth_date=BORN_62),
            ),
            accounts=(
                TraditionalIra(id="ira", balance=D(500000)),
                RothIra(id="roth"),
                CashAccount(id="cash", balance=D(200000)),
            ),
            conversion=ConversionSpec(
                source_ids=("ira",), target_ids={"taxpayer": "roth"}, ceiling=ceiling
            ),
        ),
        rules,
        NO_GROWTH,
    )
    return res.conversions, irmaa_magi(magi_inputs(res.tax_input, res.tax)).amount


def test_conversion_fills_to_last_dollar_under_irmaa_tier_1(rules: TaxRules) -> None:
    """2026 joint IRMAA tier 1 starts at MAGI "greater than 218,000", so 218,000 is the last
    dollar without a surcharge. Wages 150,000, no other income: MAGI = AGI = 150,000 + C, so
    C = 68,000. One more dollar (218,001) would be tier 1."""
    converted, magi = _conversion_year(rules, D(150000))
    assert converted == D(68000)
    assert magi == D(218000)
    assert rules.irmaa.tiers.value is not None
    joint = rules.irmaa.tiers.value.joint
    assert tier_for(joint, D(218000)) == 0
    assert tier_for(joint, D(218001)) == 1


@pytest.mark.parametrize(
    ("wages", "expected"),
    [
        (D(217999), D(1)),  # threshold - 1: one dollar of room
        (D(218000), D(0)),  # at the threshold: no room
        (D(218001), D(0)),  # over it already: no conversion
    ],
)
def test_conversion_irmaa_boundary(rules: TaxRules, wages: Decimal, expected: Decimal) -> None:
    converted, magi = _conversion_year(rules, wages)
    assert converted == expected
    assert magi == wages + expected


def test_conversion_record_has_no_additional_tax_and_makes_a_layer(rules: TaxRules) -> None:
    """A conversion before 59½ is ordinary income but not an early distribution (IRC
    408A(d)(3)(A)(ii)); the Roth IRA gets a 2026 conversion layer, all taxable."""
    res = step_year(
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.SINGLE,
                taxpayer=PersonYear(birth_date=date(1980, 1, 1)),
            ),
            accounts=(
                TraditionalIra(id="ira", balance=D(50000)),
                RothIra(id="roth"),
                CashAccount(id="cash", balance=D(10000)),
            ),
            conversion=ConversionSpec(
                source_ids=("ira",), target_ids={"taxpayer": "roth"}, amount=D(20000)
            ),
        ),
        rules,
        NO_GROWTH,
    )
    conv = next(w for w in res.withdrawals if w.purpose == "conversion")
    assert conv.amount == D(20000) and conv.additional_tax == 0 and conv.exception
    roth = next(a for a in res.accounts if a.id == "roth")
    assert isinstance(roth, RothIra)
    assert [(c.year, c.taxable) for c in roth.conversions] == [(2026, D(20000))]
    assert roth.first_contribution_year == 2026
    # 20,000 - 16,100 = 3,900 taxable: row 3,900-3,950, midpoint 3,925 x 10% = 392.50 -> 393
    assert res.tax.taxable_income == 3900 and res.tax.total_tax == 393


def test_zero_percent_gain_harvest_hand_calc(rules: TaxRules) -> None:
    """Single, 62, no other income; spending 40,000 from cash. Brokerage 300,000 with basis
    100,000. The 0% gains bracket (single) runs to taxable income 49,450, and the standard
    deduction is 16,100, so the harvest is 49,450 + 16,100 = 65,550 of long-term gain at 0% tax
    (one more dollar is taxable income 49,451, in the 15% bracket). Basis rises by the harvest;
    the balance does not change."""
    res = step_year(
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.SINGLE, taxpayer=PersonYear(birth_date=BORN_62)
            ),
            accounts=(
                CashAccount(id="cash", balance=D(100000)),
                TaxableAccount(id="tax", balance=D(300000), cost_basis=D(100000)),
            ),
            spending=D(40000),
            harvest_gains=True,
        ),
        rules,
        NO_GROWTH,
    )
    assert res.harvested_gains == D(65550)
    assert res.tax.taxable_income == 49450
    assert res.tax.total_tax == 0
    tax = next(a for a in res.accounts if a.id == "tax")
    assert isinstance(tax, TaxableAccount)
    assert tax.balance == D(300000) and tax.cost_basis == D(165550)


def _rmd_year(rules: TaxRules, ira: Decimal) -> YearResult:
    return step_year(
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.SINGLE,
                taxpayer=PersonYear(
                    birth_date=date(1951, 3, 15), social_security_benefits=D(30000)
                ),
            ),
            accounts=(
                TraditionalIra(id="ira", balance=ira),
                CashAccount(id="cash", balance=D(100000)),
            ),
            spending=D(50000),
        ),
        rules,
        NO_GROWTH,
    )


def test_income_waterfall_rmd_year_hand_calc(rules: TaxRules) -> None:
    """Single, born 1951 (75 in 2026, RMD age 73), IRA 1,000,000 at the prior Dec 31, SS 30,000.

    RMD = 1,000,000 / 24.6 (Uniform Lifetime Table, age 75) = 40,650.41 (rounded up), line 4b
    40,650. Pub. 915 Worksheet 1: provisional income 40,650 + 15,000 = 55,650 over the 34,000
    adjusted base: 85% x 21,650 = 18,402.50, plus the lesser of 4,500 or half the 9,000 between
    the base amounts = 4,500, total 22,902.50 -> 22,903 (under 85% of benefits, 25,500).
    Total income 40,650 + 22,903 = 63,553 = AGI. Deductions: 16,100 + 2,050 (65 or older,
    unmarried) = 18,150 standard, plus the senior deduction 6,000 (MAGI under 75,000): the
    tax-free zone is 24,150. Taxable income 63,553 - 24,150 = 39,403; the RMD alone is
    40,650 - 24,150 = 16,500 over the zone. Tax: row 39,400-39,450, midpoint 39,425:
    1,240 + 12% x (39,425 - 12,400) = 1,240 + 3,243 = 4,483. Spending comes from cash."""
    res = _rmd_year(rules, D(1000000))
    assert res.rmds[0].amount == D("40650.41")
    w = income_waterfall(res, rules, FilingStatus.SINGLE)
    assert w.rmd == 40650
    assert w.taxable_social_security == 22903
    assert w.other_ordinary == 0 and w.preferential == 0
    assert w.total_income == 63553 and w.agi == 63553
    assert w.standard_deduction == 18150 and w.senior_deduction == 6000
    assert w.tax_free_zone == 24150 and w.zone_left == 0
    assert w.taxable_income == 39403
    assert w.rmd_alone_over_zone == 16500
    assert w.income_tax == 4483
    keys = {t.key: t for t in w.thresholds}
    assert keys["ss_adjusted_base"].distance == 34000 - 55650
    assert keys["ltcg_0_top"].distance == 49450 - 39403
    assert w.nearest == "ltcg_0_top"  # 10,047 below the 0% gains top; the 12% top is 50,400


def test_rmd_threshold_balance(rules: TaxRules) -> None:
    """RMD tax threshold = tax-free zone x divisor. Same household in 2026: zone 24,150 (as
    above), divisor 24.6 at age 75, so 24,150 x 24.6 = 594,090. A 1,000,000 IRA is over it (the
    RMD alone is taxed from the first year); a 500,000 IRA (RMD 20,325.21) is not."""

    def scenario(balance: Decimal) -> Scenario:
        return Scenario(
            start_year=2026,
            end_year=2026,
            filing_status=FilingStatus.SINGLE,
            taxpayer=PersonPlan(
                birth_date=date(1951, 3, 15),
                social_security=SocialSecurityPlan(current_monthly_benefit=D(2500)),
            ),
            accounts=(
                AccountPlan(
                    account=TraditionalIra(id="ira", balance=balance),
                    asset_mix={"stocks": D(1)},
                ),
                AccountPlan(account=CashAccount(id="cash", balance=D(100000))),
            ),
            spending=SpendingPlan(annual=D(50000)),
        )

    big = project(scenario(D(1000000)), [rules]).rmd_outlook
    assert big.first_rmd_year == 2026 and big.first_rmd_age == 75
    assert big.divisor_at_start == D("24.6")
    assert big.tax_free_zone_at_start == 24150
    assert big.threshold_balance == D("594090.00")
    assert big.threshold_year == 2026
    small = project(scenario(D(500000)), [rules]).rmd_outlook
    assert small.threshold_balance == D("594090.00")
    assert small.threshold_year is None
