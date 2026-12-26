"""Step 12 golden tests: each spending strategy over a few years, worked by hand.

Setup unless stated: single, no wages, Social Security or pension, so guaranteed income is 0 and
the spending need equals the strategy's draw. The money is in one Roth IRA held as contributions
(basis): withdrawals are tax-free and federal tax is 0, so each year's end balance is
(start - spending) x (1 + return) (flows happen before growth, accounts/growth.py), rounded to the
cent. Inflation 3%.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_engine.accounts import RothIra
from planner_engine.markets.returns import ASSET_CLASSES, AssetClass, YearlyPath
from planner_engine.projection import AccountPlan, PersonPlan, Scenario, SpendingPlan, project
from planner_engine.projection.models import Assumptions, ProjectionResult
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.withdrawals.models import SpendingStrategy
from planner_engine.withdrawals.policy import vpw_rate
from premium_off import premiums_excluded

ROOT = Path(__file__).resolve().parents[1]
D = Decimal


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _scenario(
    strategy: dict[str, Any],
    *,
    born: date = date(1964, 6, 1),
    years: int = 4,
    mix: dict[AssetClass, Decimal] | None = None,
    stocks: str = "0.05",
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=born),
        accounts=(
            AccountPlan(
                account=RothIra(id="roth", contributions=D(1000000), first_contribution_year=2000),
                asset_mix=mix or {"stocks": D(1)},
            ),
        ),
        spending=SpendingPlan(annual=D(0), strategy=SpendingStrategy(**strategy)),
        assumptions=Assumptions(
            inflation=D("0.03"),
            returns={"stocks": D(stocks), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
        ),
    )


def _path(stocks: list[str], *, bonds: str = "0", cash: str = "0") -> YearlyPath:
    rates: list[dict[AssetClass, Decimal]] = []
    for s in stocks:
        r: dict[AssetClass, Decimal] = {c: D(0) for c in ASSET_CLASSES}
        r.update(stocks=D(s), bonds=D(bonds), cash=D(cash))
        rates.append(r)
    return YearlyPath(label="test path", start_year=2026, rates=tuple(rates))


def _spend(res: ProjectionResult) -> list[Decimal]:
    return [r.base_spending for r in res.rows]


def test_four_percent_rule_on_fixed_returns(rules: list[TaxRules]) -> None:
    """4% rule, stocks 5%, inflation 3%, from 1,000,000.

    2026: draw 4% x 1,000,000 = 40,000.00; end (1,000,000 - 40,000) x 1.05 = 1,008,000.00
    2027: 40,000 x 1.03 = 41,200.00;          end (1,008,000 - 41,200) x 1.05 = 1,015,140.00
    2028: 40,000 x 1.03^2 = 42,436.00;        end (1,015,140 - 42,436) x 1.05 = 1,021,339.20
    2029: 40,000 x 1.03^3 = 43,709.08;        end (1,021,339.20 - 43,709.08) x 1.05
                                                  = 977,630.12 x 1.05 = 1,026,511.626 -> .63

    Schema 26 charges Medicare premiums: born 1964-06-01 the household is on Part B from May 2029
    (8 months). Part B = 202.90 x 1.03^3 x 8 = 1,773.68 (the 2026 premium inflated at the 3%
    assumption, rules/2026.yaml); it is paid from the Roth IRA before it grows, so 2029 ends
    (1,021,339.20 - 43,709.08 - 1,773.68) x 1.05 = 975,856.44 x 1.05 = 1,024,649.262 -> .26. The
    first three years and every spending amount are unchanged; with the charge excluded the original
    1,026,511.63 holds.
    """
    strategy = {"kind": "fixed_real", "rate": "0.04", "start_year": 2026}
    with premiums_excluded():
        old = project(_scenario(strategy), rules)
    assert old.rows[3].end_total == D("1026511.63")
    res = project(_scenario(strategy), rules)
    assert _spend(res) == [D("40000.00"), D("41200.00"), D("42436.00"), D("43709.08")]
    assert [r.spending for r in res.rows] == _spend(res)
    assert [r.end_total for r in res.rows] == [
        D("1008000.00"),
        D("1015140.00"),
        D("1021339.20"),
        D("1024649.26"),
    ]
    assert res.rows[3].health_premiums.medicare_part_b == D("1773.68")
    assert all(r.federal_tax == 0 for r in res.rows)
    assert res.rows[0].spending_rule == "first year: rate x portfolio"
    assert res.rows[1].spending_rule == "last amount + inflation"
    step = next(t for t in res.rows[1].trace if t.step == "spending_strategy")
    assert step.lines["first_year_draw"] == D("40000.00") and step.lines["draw"] == D("41200.00")


def test_strategy_waits_for_its_start_year(rules: list[TaxRules]) -> None:
    """Before the start year the plan's fixed spending (0 here) applies."""
    res = project(_scenario({"kind": "fixed_real", "start_year": 2028}), rules)
    assert _spend(res)[:2] == [D(0), D(0)]
    # 2028 portfolio: 1,000,000 x 1.05^2 = 1,102,500 -> 4% = 44,100.00
    assert _spend(res)[2] == D("44100.00")
    assert [r.spending_rule for r in res.rows][:3] == [
        "fixed",
        "fixed",
        "first year: rate x portfolio",
    ]


def test_constant_percent(rules: list[TaxRules]) -> None:
    """5% of each year's portfolio: 50,000.00; then (950,000 x 1.05 = 997,500) x 5% = 49,875.00."""
    res = project(
        _scenario({"kind": "constant_percent", "rate": "0.05", "start_year": 2026}), rules
    )
    assert _spend(res)[:2] == [D("50000.00"), D("49875.00")]


def test_guardrails_cut_skip_and_raise(rules: list[TaxRules]) -> None:
    """Guyton-Klinger, initial 5% of 1,000,000 = 50,000, guardrails +/-20% (cut above 6%, raise
    below 4%), cuts and raises 10%, no final-years exemption. Stocks -30%, +10%, +80%, 0%.

    2026: 50,000.00 (first year). End (1,000,000 - 50,000) x 0.70 = 665,000.00.
    2027: last year lost money (growth -285,000) and 50,000 / 665,000 = 7.52% > 5%: no inflation
          raise, 50,000; current rate 7.52% > 6%: cut 10% -> 45,000.00.
          End (665,000 - 45,000) x 1.10 = 682,000.00.
    2028: 45,000 x 1.03 = 46,350; 46,350 / 682,000 = 6.796% > 6%: cut -> 41,715.00.
          End (682,000 - 41,715) x 1.80 = 1,152,513.00.
    2029: 41,715 x 1.03 = 42,966.45; 42,966.45 / 1,152,513 = 3.728% < 4%: raise 10%
          -> 47,263.095 -> 47,263.10.
    """
    s = _scenario(
        {"kind": "guardrails", "rate": "0.05", "start_year": 2026, "no_cut_final_years": 0}
    )
    res = project(s, rules, _path(["-0.30", "0.10", "0.80", "0"]))
    assert _spend(res) == [D("50000.00"), D("45000.00"), D("41715.00"), D("47263.10")]
    assert [r.end_total for r in res.rows][:3] == [
        D("665000.00"),
        D("682000.00"),
        D("1152513.00"),
    ]
    rules_fired = [r.spending_rule for r in res.rows]
    assert rules_fired[1] == (
        "no inflation raise after a losing year; above the upper guardrail: cut 10%"
    )
    assert rules_fired[2] == "last + inflation; above the upper guardrail: cut 10%"
    assert rules_fired[3] == "last + inflation; below the lower guardrail: raise 10%"


def test_guardrails_no_cut_in_final_years(rules: list[TaxRules]) -> None:
    """With the default 15 final years exempt, a 4-year plan never cuts: 2027 skips inflation
    after the loss (50,000) and stays there although it is above the guardrail."""
    s = _scenario({"kind": "guardrails", "rate": "0.05", "start_year": 2026})
    res = project(s, rules, _path(["-0.30", "0.10", "0.80", "0"]))
    assert _spend(res)[1] == D("50000.00")
    assert "final years: no cut" in res.rows[1].spending_rule


def test_floor_and_ceiling(rules: list[TaxRules]) -> None:
    """5% of the portfolio between a floor of 45,000 and a ceiling of 60,000 (start-year dollars).

    2026: 5% x 1,000,000 = 50,000.00 (inside). End 950,000 x 0.70 = 665,000.00.
    2027: 5% x 665,000 = 33,250 < floor 45,000 x 1.03 = 46,350.00 -> 46,350.00.
          End (665,000 - 46,350) x 2.00 = 1,237,300.00.
    2028: 5% x 1,237,300 = 61,865 > ceiling 60,000 x 1.03^2 = 63,654 -> no, inside: 61,865.00.
    """
    s = _scenario(
        {
            "kind": "floor_ceiling",
            "rate": "0.05",
            "floor": "45000",
            "ceiling": "60000",
            "start_year": 2026,
        },
        years=3,
    )
    res = project(s, rules, _path(["-0.30", "1.00", "0"]))
    assert _spend(res) == [D("50000.00"), D("46350.00"), D("61865.00")]
    assert [r.spending_rule for r in res.rows] == [
        "rate x portfolio",
        "floor (indexed)",
        "rate x portfolio",
    ]


def test_vpw_table_value() -> None:
    """Annuity-due payment per $1: r / ((1 + r)(1 - (1 + r)^-n)).

    Age 65, final age 100: n = 100 - 65 + 1 = 36 years. 60% stocks at 5.0% real and 40% bonds at
    1.9% real: r = 0.6 x 0.05 + 0.4 x 0.019 = 0.0376. 1.0376^-36 = 0.264802; 1 - that = 0.735198;
    0.0376 / (1.0376 x 0.735198) = 0.0376 / 0.762841 = 0.049289 (4.93%). One year left: 100%.
    """
    assert vpw_rate(D("0.0376"), 36) == D("0.049289")
    assert vpw_rate(D("0.0376"), 1) == D(1)
    assert vpw_rate(D(0), 4) == D("0.25")


def test_vpw_in_a_projection(rules: list[TaxRules]) -> None:
    """Born 1961-03-01: 65 in 2026; a 60/40 portfolio (stock share from the mix):
    1,000,000 x 0.049289 = 49,289.00. 2027 at 66: n = 35, rate 0.050513 (1.0376^-35 = 0.274758,
    0.0376 / (1.0376 x 0.725242) = 0.0376 / 0.752511 = 0.049966)."""
    s = _scenario(
        {"kind": "vpw", "start_year": 2026},
        born=date(1961, 3, 1),
        years=2,
        mix={"stocks": D("0.6"), "bonds": D("0.4")},
    )
    res = project(s, rules)
    assert _spend(res)[0] == D("49289.00")
    step = next(t for t in res.rows[1].trace if t.step == "spending_strategy")
    assert step.lines["years_to_final_age"] == 35
    assert step.lines["vpw_rate"] == vpw_rate(D("0.0376"), 35) == D("0.049966")


def test_rmd_based(rules: list[TaxRules]) -> None:
    """Born 1951-06-01: 75 in 2026; Uniform Lifetime Table (Pub. 590-B Table III) divisor 24.6:
    1,000,000 / 24.6 = 40,650.406 -> 40,650.41. Below the table's first age (72) the Single Life
    Table is used: born 1961 (65 in 2026) -> divisor 22.9 -> 43,668.12."""
    res = project(
        _scenario({"kind": "rmd", "start_year": 2026}, born=date(1951, 6, 1), years=1), rules
    )
    assert _spend(res) == [D("40650.41")]
    step = next(t for t in res.rows[0].trace if t.step == "spending_strategy")
    assert step.rules == {"rmd.uniform_lifetime_table[75]": "24.6"}
    res = project(
        _scenario({"kind": "rmd", "start_year": 2026}, born=date(1961, 6, 1), years=1), rules
    )
    step = next(t for t in res.rows[0].trace if t.step == "spending_strategy")
    assert step.rules == {"distributions.sepp.single_life_table[65]": "22.9"}
    assert _spend(res) == [D("43668.12")]


def test_essentials_and_discretionary(rules: list[TaxRules]) -> None:
    """Essentials 50,000, discretionary 20,000, cut discretionary by half when the real portfolio
    is below 75% of its real start (750,000 real).

    2026: 50,000 + 20,000 = 70,000.00. End (1,000,000 - 70,000) x 0.60 = 558,000.00.
    2027: real portfolio 558,000 / 1.03 = 541,747.57 < 750,000: discretionary 20,600 x 50% =
          10,300; essentials 51,500 -> 61,800.00.
    """
    s = _scenario(
        {"kind": "essentials", "essentials": "50000", "discretionary": "20000", "start_year": 2026},
        years=2,
    )
    res = project(s, rules, _path(["-0.40", "0"]))
    assert _spend(res) == [D("70000.00"), D("61800.00")]
    assert res.rows[1].spending_rule == "portfolio below threshold: discretionary cut"


def test_bucket_fill_and_refill(rules: list[TaxRules]) -> None:
    """Buckets with a 4% budget: 40,000 a year (then +3%), cash 2 years, bonds 5 years.
    Path: stocks +10%, -20%, bonds 4%, cash 2%.

    2026: fill cash 80,000, bonds 200,000, growth 720,000: the year's mix is 8% cash, 20% bonds,
    72% stocks, so the account earns 0.08 x 2% + 0.20 x 4% + 0.72 x 10% = 8.16%:
    end (1,000,000 - 40,000) x 1.0816 = 1,038,336.00. Inside the buckets: cash (80,000 - 40,000)
    x 1.02 = 40,800, bonds 208,000, growth 792,000 (sum 1,040,800), rescaled to 1,038,336.
    2027: rescale factor 1,038,336 / 1,040,800 = 0.9976326: cash 40,703.41, bonds 207,507.58.
    Stocks rose in 2026, so refill from growth: cash up to 2 x 41,200 = 82,400; bonds are already
    above 5 x 41,200 = 206,000 (refills only top up); growth = 1,038,336 - 82,400 - 207,507.58
    = 748,428.42.
    2028: stocks fell in 2027: cash is refilled from bonds only, growth untouched.
    """
    s = _scenario(
        {"kind": "buckets", "rate": "0.04", "cash_years": 2, "bond_years": 5, "start_year": 2026},
        years=3,
    )
    res = project(s, rules, _path(["0.10", "-0.20", "0"], bonds="0.04", cash="0.02"))
    assert _spend(res) == [D("40000.00"), D("41200.00"), D("42436.00")]
    assert res.rows[0].end_total == D("1038336.00")
    y2 = next(t for t in res.rows[1].trace if t.step == "spending_strategy").lines
    assert (y2["cash_bucket"], y2["bond_bucket"], y2["growth_bucket"]) == (
        D("82400.00"),
        D("207507.58"),
        D("748428.42"),
    )
    assert res.rows[1].spending_rule == "refill cash and bonds from growth (stocks rose last year)"
    assert res.rows[2].spending_rule == "stocks fell last year: refill cash from bonds only"
    y3 = next(t for t in res.rows[2].trace if t.step == "spending_strategy").lines
    assert y3["cash_bucket"] == y3["cash_target"] == D("84872.00")


def test_fixed_strategy_is_the_default() -> None:
    assert SpendingStrategy().kind == "fixed"
    with pytest.raises(ValueError, match="floor is above"):
        SpendingStrategy(kind="floor_ceiling", floor=D(10), ceiling=D(5))
    with pytest.raises(ValueError, match="essential"):
        SpendingStrategy(kind="essentials")
