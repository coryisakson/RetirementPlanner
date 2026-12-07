"""The Social Security earnings test as a pure function (`projection/social_security.py`).

Rules (SSA, 20 CFR 404.415, 404.430): before the full retirement age (FRA) year, $1 of benefits is
withheld for each $2 of wages above the annual exempt amount; in the year the FRA is reached, $1 for
each $3 above the higher amount, counting only wages before the month of FRA; no test from the FRA
month on. The 2026 amounts (24,480 and 65,160) are in `rules/2026.yaml`, later years are indexed.

Person: born 1964-03-10, FRA 67y0m, reached on 2031-03-09 so the FRA month is March 2031.
Synthetic figures only.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.projection import RuleBook
from planner_engine.projection.social_security import earnings_test
from planner_engine.rules import TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
BORN = date(1964, 3, 10)


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def et(rules: TaxRules, *, year: int = 2026, wages: str, monthly: str = "1500", months: int = 12):
    return earnings_test(
        "taxpayer",
        year,
        birth_date=BORN,
        wages=D(wages),
        monthly=D(monthly),
        months=months,
        rules=rules,
    )


def test_under_nra_withholds_one_for_two(rules: TaxRules) -> None:
    # (44,480 - 24,480) / 2 = 10,000 of 18,000 annual benefit.
    r = et(rules, wages="44480")
    assert r.withheld == D("10000.00")
    assert r.trace.lines["excess"] == D("20000.00")
    assert r.trace.lines["withheld"] == D("10000.00")


def test_below_or_at_the_threshold_nothing(rules: TaxRules) -> None:
    assert et(rules, wages="24480").withheld == 0
    assert et(rules, wages="10000").withheld == 0
    assert et(rules, wages="24482").withheld == D("1.00")


def test_withheld_cannot_exceed_the_benefit(rules: TaxRules) -> None:
    r = et(rules, wages="500000")
    assert r.withheld == D("18000.00")


def test_part_year_benefit_caps_withholding(rules: TaxRules) -> None:
    # Entitled for 4 months only: 6,000 of benefit to withhold from.
    assert et(rules, wages="500000", months=4).withheld == D("6000.00")


def test_year_reaching_nra_one_for_three_on_prorated_wages(rules: TaxRules) -> None:
    # FRA month is March 2031: 2 of 12 months come before it. Wages 600,000 x 2/12 = 100,000;
    # exempt amount for 2031 is the 2026 65,160 indexed. Use 0% inflation so it stays 65,160:
    book = RuleBook([rules], D(0))
    r = earnings_test(
        "taxpayer",
        2031,
        birth_date=BORN,
        wages=D(600000),
        monthly=D(1500),
        months=12,
        rules=book.for_year(2031),
    )
    # (100,000 - 65,160) / 3 = 11,613.33; benefits for the 2 months before March are 3,000.
    assert r.trace.lines["counted_wages"] == D("100000.00")
    assert r.trace.lines["excess"] == D("34840.00")
    assert r.withheld == D("3000.00")
    r2 = earnings_test(
        "taxpayer",
        2031,
        birth_date=BORN,
        wages=D(400000),
        monthly=D(100),
        months=12,
        rules=book.for_year(2031),
    )
    # counted 66,666.67; excess 1,506.67; / 3 = 502.22 (under the 200 cap? cap is 2 x 100 = 200)
    assert r2.withheld == D("200.00")
    r3 = earnings_test(
        "taxpayer",
        2031,
        birth_date=BORN,
        wages=D(400000),
        monthly=D(1500),
        months=12,
        rules=book.for_year(2031),
    )
    # counted 66,666.67 - 65,160 = 1,506.67 / 3 = 502.22
    assert r3.withheld == D("502.22")


def test_nothing_from_the_nra_year_on_or_after(rules: TaxRules) -> None:
    book = RuleBook([rules], D(0))
    assert et(book.for_year(2032), year=2032, wages="900000").withheld == 0
    # no wages before March in the FRA year
    r = earnings_test(
        "taxpayer",
        2031,
        birth_date=BORN,
        wages=D(0),
        monthly=D(1500),
        months=12,
        rules=book.for_year(2031),
    )
    assert r.withheld == 0


def test_thresholds_come_from_the_rules_and_are_indexed(rules: TaxRules) -> None:
    book = RuleBook([rules], D("0.03"))
    exempt = book.for_year(2029).social_security.earnings_test_exempt.value
    assert exempt is not None
    assert exempt.under_nra_annual > D(24480)
    r = et(book.for_year(2029), year=2029, wages=str(exempt.under_nra_annual + 2000))
    assert r.withheld == D("1000.00")
    assert r.trace.rules  # the rule value used is shown
