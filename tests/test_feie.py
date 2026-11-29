"""Form 2555 module: printed IRS figures, line mechanics, validation and rule blocking."""

from __future__ import annotations

import copy
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
import yaml
from pydantic import ValidationError

from planner_engine.rules import RulesBlockedError, TaxRules, load_rules_file, parse_rules
from planner_engine.rules.loader import _DecimalLoader
from planner_engine.tax import (
    Form2555Input,
    Person,
    QualifyingTest,
    TaxInput,
    compute_federal_tax,
    form_2555,
    qualifying_days_in_year,
)

RULES_2026 = Path(__file__).resolve().parents[1] / "rules" / "2026.yaml"
RULES = load_rules_file(RULES_2026)
D = Decimal


def facts(**kw: Any) -> Form2555Input:
    base: dict[str, Any] = {
        "test": QualifyingTest.BONA_FIDE_RESIDENCE,
        "bona_fide_resident_full_tax_year": True,
        "qualifying_days": 365,
    }
    return Form2555Input(**(base | kw))


def raw_rules() -> dict[str, Any]:
    data = yaml.load(RULES_2026.read_text(), Loader=_DecimalLoader)
    assert isinstance(data, dict)
    return copy.deepcopy(data)


# --- figures printed on the 2026 form and instructions -------------------------------------------


@pytest.mark.parametrize(
    ("days", "line_29b", "line_32"),
    [
        (365, D(39870), D(21264)),  # i2555 "$39,870 (30% of $132,900)"; f2555 line 32 "$21,264"
        (276, D("30147.48"), D("16079.76")),  # i2555 example: $109.23 x 276; f2555 $58.26 x 276
        (1, D("109.23"), D("58.26")),  # the daily amounts themselves
    ],
)
def test_housing_limit_and_base_match_printed_2026_figures(
    days: int, line_29b: Decimal, line_32: Decimal
) -> None:
    r = form_2555(facts(qualifying_days=days, foreign_wages=D(200000)), RULES)
    assert r.lines["29b"] == line_29b
    assert r.lines["32"] == line_32


def test_location_limit_uses_full_year_or_daily_column() -> None:
    # Notice 2026-25: Stuttgart 46,100 full year, 126.30 daily.
    full = form_2555(facts(foreign_wages=D(200000), housing_location="DE-stuttgart"), RULES)
    assert full.lines["29b"] == D(46100)
    part = form_2555(
        facts(qualifying_days=200, foreign_wages=D(200000), housing_location="DE-stuttgart"),
        RULES,
    )
    assert part.lines["29b"] == D("126.30") * 200


def test_location_daily_column_is_annual_over_365() -> None:
    for row in RULES.federal.feie.housing_limits.locations:
        assert row.annual.value is not None and row.daily.value is not None
        assert (row.annual.value / 365).quantize(D("0.01")) == row.daily.value, row.id


def test_unknown_location_is_an_error() -> None:
    with pytest.raises(KeyError, match="XX-nowhere"):
        form_2555(facts(foreign_wages=D(1), housing_location="XX-nowhere"), RULES)


def test_null_location_limit_blocks_only_runs_using_it() -> None:
    data = raw_rules()
    row = data["federal"]["feie"]["housing_limits"]["locations"][1]
    assert row["id"] == "DE-stuttgart"
    row["annual"] = {"value": None, "todo": "TODO(verify) test"}
    rules: TaxRules = parse_rules(data)
    form_2555(facts(foreign_wages=D(100000), housing_location="DE-berlin"), rules)
    with pytest.raises(RulesBlockedError, match=r"housing_limits\.locations\[1\]\.annual"):
        form_2555(facts(foreign_wages=D(100000), housing_location="DE-stuttgart"), rules)


@pytest.mark.parametrize(
    ("start", "end", "days"),
    [
        (date(2026, 8, 14), date(2027, 3, 1), 140),  # i2555 line 31 example: 140 days
        (date(2026, 1, 1), date(2026, 10, 3), 276),  # i2555 line 29b example: 276 days
        (date(2024, 6, 1), date(2030, 1, 1), 365),
        (date(2025, 1, 1), date(2025, 12, 31), 0),
    ],
)
def test_qualifying_days_from_dates(start: date, end: date, days: int) -> None:
    f = Form2555Input(
        test=QualifyingTest.BONA_FIDE_RESIDENCE,
        bona_fide_resident_full_tax_year=True,
        qualifying_period_start=start,
        qualifying_period_end=end,
    )
    assert qualifying_days_in_year(f, 2026) == days


# --- line mechanics ------------------------------------------------------------------------------


@pytest.mark.parametrize(("full_days", "eligible"), [(329, False), (330, True), (331, True)])
def test_physical_presence_boundary(full_days: int, eligible: bool) -> None:
    r = form_2555(
        facts(
            test=QualifyingTest.PHYSICAL_PRESENCE,
            physical_presence_full_days=full_days,
            foreign_wages=D(90000),
        ),
        RULES,
    )
    assert r.eligible is eligible
    assert r.foreign_earned_income_exclusion == (D(90000) if eligible else 0)


def test_bona_fide_residence_needs_a_full_tax_year_and_foreign_tax_home() -> None:
    assert not form_2555(
        facts(bona_fide_resident_full_tax_year=False, foreign_wages=D(1)), RULES
    ).eligible
    assert not form_2555(
        facts(tax_home_in_foreign_country=False, foreign_wages=D(1)), RULES
    ).eligible


def test_housing_exclusion_limited_to_employer_provided_amounts() -> None:
    # Housing amount 18,606; employer-provided 10,000 of 100,000 wages -> 35 = 0.100,
    # 36 = 1,860.60; the rest is not deductible (no self-employment income, 27 = 43).
    r = form_2555(
        facts(
            foreign_wages=D(100000), employer_provided_amounts=D(10000), housing_expenses=D(40000)
        ),
        RULES,
    )
    assert r.lines["35"] == D("0.100")
    assert r.housing_exclusion == D("1860.60")
    assert r.lines["42"] == D(100000) - D("1860.60")
    assert r.housing_deduction == 0


def test_line_35_is_capped_at_one_and_line_36_at_line_34() -> None:
    r = form_2555(facts(foreign_wages=D(5000), housing_expenses=D(39870)), RULES)
    assert r.lines["35"] == 1
    assert r.housing_exclusion == D(5000)  # 18,606 x 1.000, but not more than line 34
    assert r.foreign_earned_income_exclusion == 0  # line 41 = 5,000 - 5,000


def test_housing_deduction_limit_and_carryforward() -> None:
    # SE income 140,000: 42 = 132,900, 47 = 7,100 < 46 = 18,606 -> 50 = 7,100, carry 11,506.
    r = form_2555(facts(foreign_self_employment_income=D(140000), housing_expenses=D(40000)), RULES)
    assert r.lines["47"] == D(7100)
    assert r.housing_deduction == D(7100)
    assert r.housing_deduction_carryforward == D(11506)
    assert r.lines["43"] + r.housing_deduction == D(140000)


def test_no_housing_part_when_expenses_below_base() -> None:
    r = form_2555(facts(foreign_wages=D(80000), housing_expenses=D(20000)), RULES)
    assert r.lines["33"] == D(20000 - 21264)
    assert r.housing_exclusion == 0 and r.housing_deduction == 0
    assert "36" not in r.lines


def test_not_elected_means_no_exclusion() -> None:
    r = form_2555(
        facts(foreign_wages=D(80000), housing_expenses=D(40000), elect_exclusion=False), RULES
    )
    assert r.foreign_earned_income_exclusion == 0
    assert r.housing_exclusion == D(18606)  # the housing exclusion is a separate election
    r = form_2555(facts(foreign_wages=D(80000), elect_exclusion=False, elect_housing=False), RULES)
    assert r.total_exclusion == 0


def test_line_44_reduces_line_45_and_the_niit_addback_pro_rata() -> None:
    r = form_2555(
        facts(
            foreign_wages=D(200000),
            housing_expenses=D(40000),
            deductions_allocable_to_excluded_income=D(3000),
        ),
        RULES,
    )
    assert r.lines["43"] == D(18606) + D(132900)
    assert r.total_exclusion == r.lines["43"] - 3000
    share = (D(3000) * D(132900) / r.lines["43"]).quantize(D("0.01"))
    assert r.niit_magi_addback == D(132900) - share


# --- federal integration -------------------------------------------------------------------------


def household(**kw: Any) -> TaxInput:
    base: dict[str, Any] = {"filing_status": "single", "taxpayer": Person(age=40)}
    return TaxInput(**(base | kw))


def test_feitw_line_2b_reduces_the_stacked_amount() -> None:
    f = facts(foreign_wages=D(150000), elect_housing=False)
    a = compute_federal_tax(
        household(wages=D(150000), taxable_interest=D(30000), foreign_earned_income=(f,)), RULES
    )
    b = compute_federal_tax(
        household(
            wages=D(150000),
            taxable_interest=D(30000),
            foreign_earned_income=(f,),
            feie_disallowed_itemized_deductions=D(40000),
        ),
        RULES,
    )
    assert a.feie is not None and b.feie is not None
    assert b.feie.lines["2c"] == a.feie.lines["2c"] - 40000
    # 2c 132,900 -> 92,900 drops the stacked base below the 24% bracket: part is taxed at 22%.
    assert a.income_tax == D("0.24") * 31000
    assert b.income_tax < a.income_tax


def test_trace_flags_disallowed_items_and_standard_deduction() -> None:
    r = compute_federal_tax(
        household(wages=D(150000), foreign_earned_income=(facts(foreign_wages=D(150000)),)),
        RULES,
    )
    steps = {t.step for t in r.trace}
    assert {
        "form_2555_taxpayer_eligibility",
        "form_2555_taxpayer_exclusion",
        "feie_limits",
    } <= steps
    limits = next(t for t in r.trace if t.step == "feie_limits")
    assert "standard deduction is not reduced" in limits.description
    assert "IRA" in limits.description
    assert r.deduction == RULES.federal.standard_deduction.base.value.single  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("kw", "message"),
    [
        (
            {"foreign_earned_income_exclusion": D(1000)},
            "not both",
        ),
        ({"wages": D(1000)}, "cannot exceed, wages"),
    ],
)
def test_input_validation(kw: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        household(
            **({"wages": D(50000), "foreign_earned_income": (facts(foreign_wages=D(50000)),)} | kw)
        )


def test_spouse_form_needs_a_joint_return() -> None:
    with pytest.raises(ValidationError, match="joint return"):
        household(wages=D(1), foreign_earned_income=(facts(owner="spouse", foreign_wages=D(1)),))


def test_one_form_per_person() -> None:
    with pytest.raises(ValidationError, match="one Form 2555 per person"):
        household(wages=D(2), foreign_earned_income=(facts(foreign_wages=D(1)),) * 2)


def test_facts_validation() -> None:
    with pytest.raises(ValidationError, match="not both"):
        facts(qualifying_period_start=date(2026, 1, 1), qualifying_period_end=date(2026, 2, 1))
    with pytest.raises(ValidationError, match="physical_presence_full_days"):
        facts(test=QualifyingTest.PHYSICAL_PRESENCE)
    with pytest.raises(ValidationError, match="employer-provided"):
        facts(foreign_wages=D(10), employer_provided_amounts=D(11))
    with pytest.raises(ValueError, match="exceed the 365 days"):
        form_2555(facts(qualifying_days=366), RULES)
