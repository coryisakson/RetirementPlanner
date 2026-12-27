"""Multi-year projection: a hand-worked 3-year golden, conservation, RMD and Social Security start
years, rule projection, real dollars, and the return-path interface.

Hand calculations use the 2026 rules (Rev. Proc. 2025-32): single standard deduction $16,100, 10%
to $12,400 then 12%, and the Tax Table midpoint method below $100,000 ($50 rows from $3,000; the
row layout is not indexed). Projected years scale indexed amounts by (1 + inflation)^years and
round to the source precision (whole dollars).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_api.sample import sample_scenario
from planner_engine.accounts import CashAccount, EmployerPlan, RothIra, TraditionalIra
from planner_engine.markets.returns import FixedReturnPath, MixReturns
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    ProjectionResult,
    Scenario,
    SocialSecurityPlan,
    SpendingPlan,
    claim_adjustment,
    project,
    real,
)
from planner_engine.rules import FilingStatus, RulesBlockedError, TaxRules, load_rules_file
from premium_off import premiums_excluded

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
ZERO_RETURNS = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _returns(**kw: Decimal) -> dict[str, Decimal]:
    return {**ZERO_RETURNS, **kw}


# --- hand-worked golden --------------------------------------------------------------------------


def golden_scenario() -> Scenario:
    return Scenario(
        name="golden 3-year",
        start_year=2026,
        end_year=2028,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1964, 6, 1)),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(5000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(300000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(30000)),
        assumptions=Assumptions(inflation=D("0.02"), returns=_returns(bonds=D("0.05"))),
    )


def test_golden_three_year_projection(rules: list[TaxRules]) -> None:
    """Single, born 1964-06-01 (62 in 2026, past 59½, under 65: no senior deduction), no wages or
    Social Security. Cash $5,000 earning 0%; traditional IRA $300,000, all bonds at 5%. Spending
    $30,000 in 2026 dollars, inflation 2%. Baseline order: cash, then the IRA; each IRA dollar is
    ordinary income, so the IRA draw W must cover spending - cash + its own tax.

    2026 (verified rules). Spending 30,000. Cash 5,000, IRA W. TI = W - 16,100.
      W=25,000: TI 8,900, row 8,900-8,950, mid 8,925 x 10% = 892.50 -> 893
      W=25,893: TI 9,793, row 9,750-9,800, mid 9,775 -> 977.50 -> 978
      W=25,978: TI 9,878, row 9,850-9,900, mid 9,875 -> 987.50 -> 988
      W=25,988: TI 9,888, same row -> 988; 5,000 + 25,988 = 30,000 + 988. Done.
      End: cash 0; IRA (300,000 - 25,988) x 1.05 = 287,712.60.

    2027 (projected 1 year, factor 1.02): standard deduction 16,100 x 1.02 = 16,422; 10% bracket
    to 12,400 x 1.02 = 12,648 (10% part 1,264.80). Spending 30,000 x 1.02 = 30,600, all from IRA.
      W=30,600: TI 14,178, mid 14,175: 1,264.80 + 12% x 1,527 (183.24) = 1,448.04 -> 1,448
      W=32,048: TI 15,626, mid 15,625: 1,264.80 + 12% x 2,977 (357.24) = 1,622.04 -> 1,622
      W=32,222: TI 15,800, mid 15,825: 1,264.80 + 12% x 3,177 (381.24) = 1,646.04 -> 1,646
      W=32,246: TI 15,824, same row -> 1,646. Done.
      End: IRA (287,712.60 - 32,246) x 1.05 = 268,239.93.

    2028 (projected 2 years, factor 1.0404): standard deduction 16,750.44 -> 16,750; 10% bracket
    to 12,900.96 -> 12,901 (10% part 1,290.10). Spending 30,000 x 1.0404 = 31,212.
      W=31,212: TI 14,462, mid 14,475: 1,290.10 + 12% x 1,574 (188.88) = 1,478.98 -> 1,479
      W=32,691: TI 15,941, mid 15,925: 1,290.10 + 12% x 3,024 (362.88) = 1,652.98 -> 1,653
      W=32,865: TI 16,115, mid 16,125: 1,290.10 + 12% x 3,224 (386.88) = 1,676.98 -> 1,677
      W=32,889: TI 16,139, same row -> 1,677. Done.
      End: IRA (268,239.93 - 32,889) x 1.05 = 247,118.4765 -> 247,118.48.
    """
    res = project(golden_scenario(), rules)
    r26, r27, r28 = res.rows
    assert [r.year for r in res.rows] == [2026, 2027, 2028]
    assert [(r.rules_status, r.rules_projected_from) for r in res.rows] == [
        ("verified", None),
        ("projected", 2026),
        ("projected", 2026),
    ]
    assert r26.ages == {"taxpayer": 62}

    assert [(w.account_id, w.amount) for w in r26.withdrawals] == [
        ("cash", D(5000)),
        ("ira", D(25988)),
    ]
    assert (r26.taxable_income, r26.federal_tax) == (D(9888), D(988))
    assert r26.end_balances == {"cash": D(0), "ira": D("287712.60")}

    assert r27.spending == D(30600)
    assert [(w.account_id, w.amount) for w in r27.withdrawals] == [("ira", D(32246))]
    assert (r27.taxable_income, r27.federal_tax) == (D(15824), D(1646))
    assert r27.end_balances["ira"] == D("268239.93")

    assert r28.spending == D(31212)
    assert [(w.account_id, w.amount) for w in r28.withdrawals] == [("ira", D(32889))]
    assert (r28.taxable_income, r28.federal_tax) == (D(16139), D(1677))
    assert r28.end_balances["ira"] == D("247118.48")

    for r in res.rows:
        assert r.shortfall == 0 and not r.shortfall_flag and r.penalties == ()
        assert r.marginal_rate == (D("0.10") if r.year == 2026 else D("0.12"))
        assert r.withdrawals_by_treatment.get("ordinary", D(0)) == r.income.taxable_distributions
    assert r26.effective_rate == D("0.0380")  # 988 / 25,988 = 0.03802 total income
    assert res.summary.lifetime_federal_tax == D(988 + 1646 + 1677)
    assert res.return_path.startswith("fixed (")


def test_golden_trace_shows_the_math(rules: list[TaxRules]) -> None:
    r27 = project(golden_scenario(), rules).rows[1]
    steps = [t.step for t in r27.trace]
    assert steps[0] == "rules" and "projected from 2026" in r27.trace[0].description
    spending = next(t for t in r27.trace if t.step == "spending")
    assert spending.lines["indexed_spending"] == D(30600)
    assert "gross_up" in steps and "tax_summary" in steps and "growth_ira" in steps


def test_real_dollars_derived_from_nominal(rules: list[TaxRules]) -> None:
    res = project(golden_scenario(), rules)
    r28 = res.rows[2]
    assert r28.deflator == D("1.0404")
    assert real(r28.spending, r28) == D(30000)  # indexed spending is flat in real terms
    assert res.summary.ending_balance_real == real(r28.end_total, r28)


# --- conservation --------------------------------------------------------------------------------


def _sample(**changes: Any) -> Scenario:
    data = sample_scenario()
    data.update(changes)
    return Scenario.model_validate(data)


@pytest.mark.parametrize("scenario", [golden_scenario(), _sample()], ids=["golden", "sample"])
def test_conservation_each_year(rules: list[TaxRules], scenario: Scenario) -> None:
    """Accounts: end = start + contributions + growth - withdrawals + surplus deposited.
    Cash: wages + SS + pension - household contributions + withdrawals = spending + tax + surplus
    - shortfall. Each year's end balances are the next year's start. Schema 26: the computed health
    premiums (ACA net of credit, Part B, IRMAA) are paid from the same cash, so they join the
    right-hand side; entered premiums and out-of-pocket are already in spending. The local cash
    cost (state income tax, asset taxes, health abroad, less the credit) is paid from it too: the
    sample pays Idaho tax since a location with no timeline is one open entry."""
    res = project(scenario, rules)
    prev: dict[str, Decimal] | None = None
    for r in res.rows:
        start = sum(r.start_balances.values(), D(0))
        assert r.end_total == (
            start + r.contributions + r.growth - r.withdrawals_total + r.surplus_deposited
        )
        inc = r.income
        cash_in = (
            inc.wages
            + inc.social_security
            + inc.pension
            - r.contributions_from_household
            + r.withdrawals_total
        )
        assert (
            cash_in
            == r.total_spending
            + r.federal_tax
            + r.health_premiums.computed
            + (r.local.net_cost if r.local is not None else D(0))
            + r.surplus
            - r.shortfall
        ), r.year
        if prev is not None:
            assert r.start_balances == prev
        prev = r.end_balances
        assert all(b >= 0 for b in r.end_balances.values())


# --- RMD and Social Security start years ---------------------------------------------------------


def _ira_owner(born: date, start: int, end: int, **person: Any) -> Scenario:
    return Scenario(
        start_year=start,
        end_year=end,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=born, **person),
        accounts=(
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(500000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(0)),
        assumptions=Assumptions(inflation=D("0.02"), returns=_returns(bonds=D("0.04"))),
    )


def test_rmd_starts_at_73_for_1955_birth(rules: list[TaxRules]) -> None:
    """Born 1955-06-01: applicable age 73, reached in 2028. Without premiums charged, RMD 2028 =
    500,000 x 1.04^2 / 26.5. Schema 26 pays Medicare Part B (born 1955: on Medicare all three
    years) out of the IRA before the first RMD: 2,434.80 in 2026 and 2,483.50 in 2027 (2% indexed),
    so the 2028 start balance is ((500,000 - 2,434.80) x 1.04 - 2,483.50) x 1.04 = 535,583.68 and
    the RMD 535,583.68 / 26.5 = 20,210.71 (rounded to the cent)."""
    with premiums_excluded():  # the numbers before premiums were charged
        old = project(_ira_owner(date(1955, 6, 1), 2026, 2029), rules)
    assert old.rows[2].rmd_required == D(
        "20407.55"
    )  # 540,800 / 26.5 = 20,407.547 -> up to the cent
    res = project(_ira_owner(date(1955, 6, 1), 2026, 2029), rules)
    assert [r.rmd_required > 0 for r in res.rows] == [False, False, True, True]
    assert res.summary.first_rmd_year == 2028
    r28 = res.rows[2]
    assert r28.rmd_required == D("20210.71")
    assert r28.withdrawals_by_treatment == {"ordinary": D("20210.71")}
    # RMD cash beyond spending, tax and the Part B premium is spent (no Reinvest surplus), not
    # deposited
    assert r28.surplus_spent == r28.rmd_required - r28.federal_tax - r28.health_premiums.computed
    assert r28.surplus == 0 and r28.surplus_deposited == 0


def test_rmd_starts_at_75_for_1960_birth(rules: list[TaxRules]) -> None:
    res = project(_ira_owner(date(1960, 3, 2), 2033, 2036), rules)
    assert res.summary.first_rmd_year == 2035
    assert [r.rmd_required > 0 for r in res.rows] == [False, False, True, True]


def test_still_working_plan_has_no_rmd_until_retirement_year(rules: list[TaxRules]) -> None:
    """Born 1955-06-01, still at the employer whose 401(k) this is until 2030-01-01: the plan's
    RMDs wait for the separation year (2030), although 73 is reached in 2028."""
    scenario = Scenario(
        start_year=2027,
        end_year=2031,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1955, 6, 1), wages=D(60000), retirement_date=date(2030, 1, 1)
        ),
        accounts=(
            AccountPlan(
                account=EmployerPlan(id="k", pre_tax=D(400000)),
                asset_mix={"stocks": D(1)},
                current_employer=True,
            ),
            AccountPlan(account=CashAccount(id="cash", balance=D(20000))),
        ),
        spending=SpendingPlan(annual=D(40000)),
    )
    res = project(scenario, rules)
    assert [r.year for r in res.rows if r.rmd_required > 0] == [2030, 2031]
    assert [r.working["taxpayer"] for r in res.rows] == [True, True, True, False, False]


def test_social_security_start_year_and_months(rules: list[TaxRules]) -> None:
    """Born 1960-03-02 (62 reached on 2022-03-01). Claim at 67: FRA 67 is reached 2027-03-01, so
    benefits run March-December 2027 (10 months) at the full PIA, indexed one year."""
    scenario = _ira_owner(
        date(1960, 3, 2),
        2026,
        2028,
        social_security=SocialSecurityPlan(pia_monthly=D(2000), claim_age_years=67),
    )
    res = project(scenario, rules)
    assert [r.income.social_security for r in res.rows] == [
        D(0),
        D(2040) * 10,  # 2,000 x 1.02 x 10 months
        D("2080.80") * 12,
    ]
    assert res.summary.social_security_start == {"taxpayer": 2027}


# --- claiming-age adjustment (20 CFR 404.409 / 404.410 / 404.313) ---------------------------------


@pytest.mark.parametrize(
    ("born", "years", "months", "reduction", "credit", "factor"),
    [
        # FRA 67; at 62 the first full month is 60 months early: 1 - 36x5/9% - 24x5/12% = 70%
        (date(1960, 3, 2), 62, 0, 60, 0, D("0.70")),
        # A mid-month birthday: 62 is reached 2022-03-14, first full month April: 59 months
        (date(1960, 3, 15), 62, 0, 59, 0, D(1) - D(36 * 5) / 900 - D(23 * 5) / 1200),
        (date(1960, 3, 2), 67, 0, 0, 0, D(1)),
        # Delay to 70: 36 months x 2/3% = 24%
        (date(1960, 3, 2), 70, 0, 0, 36, D("1.24")),
        # Born January 1, 1960: treated as born in 1959 (FRA 66y10m); 70 -> 38 months of credit
        (date(1960, 1, 1), 70, 0, 0, 38, D(1) + D(38 * 2) / 300),
        # Born 1955-06-15: FRA 66y2m (August 2021); claim 66y0m (June 2021, first full month July)
        (date(1955, 6, 15), 66, 0, 1, 0, D(1) - D(5) / 900),
        # Born 1941-06-02: FRA 65y8m; delayed-credit cohort 5/8% per month, 52 months to 70
        (date(1941, 6, 2), 70, 0, 0, 52, D(1) + D(52 * 5) / 800),
    ],
)
def test_claim_adjustment(
    rules: list[TaxRules],
    born: date,
    years: int,
    months: int,
    reduction: int,
    credit: int,
    factor: Decimal,
) -> None:
    adj = claim_adjustment(born, years, months, rules[0])
    assert (adj.reduction_months, adj.credit_months) == (reduction, credit)
    assert adj.factor == factor


def test_claim_adjustment_without_delayed_credit_row(rules: list[TaxRules]) -> None:
    with pytest.raises(ValueError, match="no delayed retirement credit row"):
        claim_adjustment(date(1938, 6, 2), 70, 0, rules[0])


# --- blocked rules, inputs, return paths ---------------------------------------------------------


def test_null_rmd_cohort_blocks_the_run(rules: list[TaxRules]) -> None:
    with pytest.raises(RulesBlockedError, match=r"rmd\.applicable_age_by_birth_date\[3\]"):
        project(_ira_owner(date(1959, 5, 5), 2026, 2027), rules)


def test_years_before_verified_rules_are_rejected(rules: list[TaxRules]) -> None:
    with pytest.raises(ValueError, match="first verified year is 2026"):
        project(_ira_owner(date(1965, 1, 1), 2025, 2026), rules)


def test_wages_pro_rated_in_retirement_year(rules: list[TaxRules]) -> None:
    """Retire 2027-07-01: 6 of 12 months worked; wages indexed at 3% wage growth."""
    scenario = Scenario(
        start_year=2026,
        end_year=2028,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1970, 1, 10),
            wages=D(100000),
            wage_growth=D("0.03"),
            retirement_date=date(2027, 7, 1),
        ),
        accounts=(AccountPlan(account=CashAccount(id="cash", balance=D(1000))),),
        spending=SpendingPlan(annual=D(20000)),
    )
    res = project(scenario, rules)
    assert [r.income.wages for r in res.rows] == [D(100000), D(51500), D(0)]


def test_mix_returns_blend_asset_classes() -> None:
    path = FixedReturnPath(_returns(stocks=D("0.08"), bonds=D("0.04")))  # type: ignore[arg-type]
    mix = MixReturns(path, {"r": {"stocks": D("0.6"), "bonds": D("0.4")}})
    roth = RothIra(id="r", contributions=D(1), first_contribution_year=2020)
    assert mix.rate(2030, roth) == D("0.064")
    with pytest.raises(ValueError, match="real_estate"):
        FixedReturnPath({"stocks": D(0), "bonds": D(0), "cash": D(0)})


def test_custom_return_path_plugs_in(rules: list[TaxRules]) -> None:
    """Any object with `label` and `returns(year)` drives the projection (Monte Carlo later)."""

    class Alternating:
        label = "alternating"

        def returns(self, year: int) -> dict[str, Decimal]:
            return _returns(bonds=D("0.10") if year % 2 else D("-0.10"))

    scenario = _ira_owner(date(1970, 1, 10), 2026, 2027)
    res = project(scenario, rules, Alternating())  # type: ignore[arg-type]
    assert res.return_path == "alternating"
    assert [r.end_balances["ira"] for r in res.rows] == [D(450000), D(495000)]


def test_sample_runs_forty_years(rules: list[TaxRules]) -> None:
    res: ProjectionResult = project(_sample(), rules)
    assert (res.start_year, res.end_year, len(res.rows)) == (2026, 2065, 40)
    assert res.summary.first_rmd_year == 2043  # Alex, born 1968: age 75
    assert res.summary.social_security_start == {"taxpayer": 2035, "spouse": 2034}
    assert res.rows[0].working == {"taxpayer": True, "spouse": False}
