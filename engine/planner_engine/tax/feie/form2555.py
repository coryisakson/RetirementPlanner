"""Form 2555 (2026): foreign earned income exclusion, housing exclusion and housing deduction.

Pure: one person's foreign-earned-income facts and a `TaxRules` year in, Form 2555 lines out. Line
numbers are those of the 2026 Form 2555 (https://www.irs.gov/pub/irs-pdf/f2555.pdf). On a joint
return each spouse who claims an exclusion files a separate Form 2555 (Instructions for Form 2555,
Part VII), so this runs once per person.

Order (the form's): Part VI housing (lines 28-36) -> Part VII exclusion (lines 37-42), limited to
foreign earned income less the housing exclusion -> Part VIII total (43-45) -> Part IX housing
deduction (46-50), limited to foreign earned income less both exclusions. Pub. 54 ch. 4: "If you
choose the foreign housing exclusion, you must figure it before figuring your foreign earned income
exclusion."

Rounding: inputs are rounded half up to whole dollars as they enter the form. Products (lines 29b,
32, 36, 40) keep cents, rounded half up to the cent; the instructions' own example enters
"$30,147.48 on line 29b". Lines 35 and 39 are decimals "rounded to at least three places"; three
places are used, half up. Daily amounts (line 32's $58.26, the $109.23 general limit) are the annual
amount / days in the tax year rounded to the cent, which reproduces the printed 2026 figures. Line
45 and line 50 are rounded to whole dollars by the federal tax core when entered on Schedule 1.

Married couples sharing a household may figure housing jointly (one base amount, one spouse
claims) or separately. Both are covered by giving each spouse their own housing expenses: putting
all of the household's expenses on one spouse is the joint method.

Not modelled: the housing deduction carryover from the prior year (line 49 is 0; the amount that
could be carried to next year is reported), income earned in another year, the 30%-of-net-profit
limit on self-employment income from a business with capital (give the allowable share), excludable
meals and lodging (line 25), and U.S. Government housing allowances.
"""

from __future__ import annotations

import calendar
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.rules.models import TaxRules
from planner_engine.tax.common import ZERO, Frozen, TraceEntry, need, positive, show, whole_dollars

Amount = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]
Days = Annotated[int, Field(ge=0, le=366)]

ONE = Decimal(1)
CENT = Decimal("0.01")
THREE_PLACES = Decimal("0.001")
NEEDED_BY = "feie"


def _cents(amount: Decimal) -> Decimal:
    return amount.quantize(CENT, rounding=ROUND_HALF_UP)


def _decimal_line(numerator: Decimal, denominator: Decimal) -> Decimal:
    """Lines 35 and 39: a decimal rounded to three places, not more than 1.000."""
    return min(ONE, (numerator / denominator).quantize(THREE_PLACES, rounding=ROUND_HALF_UP))


class QualifyingTest(StrEnum):
    BONA_FIDE_RESIDENCE = "bona_fide_residence"  # Form 2555 Part II
    PHYSICAL_PRESENCE = "physical_presence"  # Form 2555 Part III


class Form2555Input(Frozen):
    """One person's foreign earned income facts for the tax year (dollars, Decimal).

    The qualifying days (lines 31 and 38: days of the qualifying period that fall within the tax
    year) are given either as a count or as the qualifying period's first and last day.
    """

    owner: Literal["taxpayer", "spouse"] = "taxpayer"
    elect_exclusion: bool = True  # choose the foreign earned income exclusion (Part VII)
    elect_housing: bool = True  # claim the housing exclusion and/or deduction (Part VI, IX)

    tax_home_in_foreign_country: bool = True
    test: QualifyingTest
    # Bona fide residence: resident of a foreign country for an uninterrupted period that includes
    # an entire tax year.
    bona_fide_resident_full_tax_year: bool = False
    # Physical presence: full days present in a foreign country during the 12-month period.
    physical_presence_full_days: Days | None = None

    qualifying_days: Days | None = None
    qualifying_period_start: date | None = None
    qualifying_period_end: date | None = None
    days_in_tax_year: Annotated[int, Field(ge=365, le=366)] | None = None  # default: calendar

    # Part IV, in U.S. dollars. Foreign wages are part of Form 1040 line 1z; self-employment income
    # (line 20a, the allowable share) is part of Schedule 1 line 3.
    foreign_wages: Amount = Decimal(0)
    foreign_self_employment_income: Amount = Decimal(0)
    # Line 34; defaults to the foreign wages ("wages and salaries received from your employer").
    employer_provided_amounts: Amount | None = None
    housing_expenses: Amount = Decimal(0)  # line 28, for the qualifying period only
    # Row id in `federal.feie.housing_limits` (from the location profile); None = not listed.
    housing_location: str | None = None
    # Line 44: deductions allowed in figuring AGI that are allocable to the excluded income.
    deductions_allocable_to_excluded_income: Amount = Decimal(0)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        has_dates = (
            self.qualifying_period_start is not None or self.qualifying_period_end is not None
        )
        if (self.qualifying_days is None) == (not has_dates):
            raise ValueError("give qualifying_days or the qualifying period dates, not both")
        if has_dates:
            start, end = self.qualifying_period_start, self.qualifying_period_end
            if start is None or end is None or end < start:
                raise ValueError("the qualifying period needs a start and an end on or after it")
        if (
            self.test is QualifyingTest.PHYSICAL_PRESENCE
            and self.physical_presence_full_days is None
        ):
            raise ValueError("the physical presence test needs physical_presence_full_days")
        if (
            self.employer_provided_amounts is not None
            and self.employer_provided_amounts > self.foreign_wages
        ):
            raise ValueError(
                "employer-provided amounts are part of, so cannot exceed, foreign wages"
            )
        return self

    @property
    def foreign_earned_income(self) -> Decimal:
        return self.foreign_wages + self.foreign_self_employment_income


class Form2555Result(Frozen):
    owner: Literal["taxpayer", "spouse"]
    eligible: bool
    qualifying_days: int
    days_in_tax_year: int
    lines: dict[str, Decimal]
    housing_exclusion: Decimal  # line 36
    foreign_earned_income_exclusion: Decimal  # line 42
    total_exclusion: Decimal  # line 45 (to Schedule 1 line 8d)
    housing_deduction: Decimal  # line 50 (to Schedule 1 line 24j)
    housing_deduction_carryforward: Decimal  # line 46 - line 48, deductible next year only
    # Form 8960 line 13 add-back: line 42 less the part of line 44 allocable to it.
    niit_magi_addback: Decimal
    trace: list[TraceEntry]


def qualifying_days_in_year(facts: Form2555Input, tax_year: int) -> int:
    """Days of the qualifying period that fall within the (calendar) tax year, both ends counted.

    Instructions for Form 2555 (2026), line 31: "140 (August 14, 2026, through December 31, 2026)".
    """
    if facts.qualifying_days is not None:
        return facts.qualifying_days
    start, end = facts.qualifying_period_start, facts.qualifying_period_end
    assert start is not None and end is not None  # checked by the input validator
    first, last = max(start, date(tax_year, 1, 1)), min(end, date(tax_year, 12, 31))
    return max(0, (last - first).days + 1)


def _housing_limit(
    facts: Form2555Input, rules: TaxRules, days: int, full_year: bool, max_exclusion: Decimal
) -> tuple[Decimal, dict[str, str]]:
    """Form 2555 line 29b, Limit on Housing Expenses Worksheet (Instructions for Form 2555)."""
    feie, year = rules.federal.feie, rules.tax_year
    used: dict[str, str] = {}
    if facts.housing_location is not None:
        i, row = feie.housing_limits.find(facts.housing_location)
        path = f"federal.feie.housing_limits.locations[{i}]"
        annual = need(row.annual, f"{path}.annual", year, NEEDED_BY)
        daily = need(row.daily, f"{path}.daily", year, NEEDED_BY)
        used[path] = f"{feie.housing_limits.notice}: {', '.join(row.locations)} ({row.country})"
        used[f"{path}.annual"] = show(annual)
        used[f"{path}.daily"] = show(daily)
    else:
        rate = need(
            feie.housing_max_pct_of_exclusion,
            "federal.feie.housing_max_pct_of_exclusion",
            year,
            NEEDED_BY,
        )
        annual = _cents(max_exclusion * rate)
        daily = _cents(annual / (366 if calendar.isleap(year) else 365))
        used["federal.feie.housing_max_pct_of_exclusion"] = show(rate)
    limit = annual if full_year else _cents(daily * days)
    return limit, used


def form_2555(facts: Form2555Input, rules: TaxRules) -> Form2555Result:
    """Figure one person's Form 2555 Parts IV-IX. Raises `RulesBlockedError` on null rule values."""
    feie, year = rules.federal.feie, rules.tax_year
    w = whole_dollars
    max_exclusion = need(feie.max_exclusion, "federal.feie.max_exclusion", year, NEEDED_BY)
    min_days = need(
        feie.physical_presence_min_full_days,
        "federal.feie.physical_presence_min_full_days",
        year,
        NEEDED_BY,
    )
    days_in_year = facts.days_in_tax_year or (366 if calendar.isleap(year) else 365)
    days = qualifying_days_in_year(facts, year)
    if days > days_in_year:
        raise ValueError(f"{days} qualifying days exceed the {days_in_year} days in the tax year")
    full_year = days == days_in_year
    trace: list[TraceEntry] = []
    step = f"form_2555_{facts.owner}"

    # --- eligibility (Parts II-III) --------------------------------------------------------------
    if facts.test is QualifyingTest.BONA_FIDE_RESIDENCE:
        meets_test = facts.bona_fide_resident_full_tax_year
        test_text = "bona fide residence for an uninterrupted period including an entire tax year"
    else:
        full_days = facts.physical_presence_full_days or 0
        meets_test = full_days >= min_days
        test_text = (
            f"physical presence: {full_days} full days in a 12-month period (need {min_days})"
        )
    eligible = facts.tax_home_in_foreign_country and meets_test and days > 0
    trace.append(
        TraceEntry(
            step=f"{step}_eligibility",
            description=(
                f"{'Qualifies' if eligible else 'Does not qualify'}: {test_text}; tax home "
                f"{'in' if facts.tax_home_in_foreign_country else 'not in'} a foreign country; "
                f"{days} of {days_in_year} days in the qualifying period"
            ),
            rules={"federal.feie.physical_presence_min_full_days": show(min_days)},
            lines={"31": Decimal(days)},
        )
    )

    ln: dict[str, Decimal] = {
        "19": w(facts.foreign_wages),
        "20a": w(facts.foreign_self_employment_income),
    }
    ln["27"] = ln["19"] + ln["20a"]
    if not eligible:
        return Form2555Result(
            owner=facts.owner,
            eligible=False,
            qualifying_days=days,
            days_in_tax_year=days_in_year,
            lines=ln,
            housing_exclusion=ZERO,
            foreign_earned_income_exclusion=ZERO,
            total_exclusion=ZERO,
            housing_deduction=ZERO,
            housing_deduction_carryforward=ZERO,
            niit_magi_addback=ZERO,
            trace=trace,
        )

    # --- Part VI: housing amount and housing exclusion (lines 28-36) -----------------------------
    housing_exclusion = ZERO
    housing_amount = ZERO  # line 33 when positive
    if facts.elect_housing:
        base_rate = need(
            feie.housing_base_pct_of_exclusion,
            "federal.feie.housing_base_pct_of_exclusion",
            year,
            NEEDED_BY,
        )
        ln["28"] = w(facts.housing_expenses)
        ln["29b"], limit_rules = _housing_limit(facts, rules, days, full_year, max_exclusion)
        ln["30"] = min(ln["28"], ln["29b"])
        ln["31"] = Decimal(days)
        base_annual = _cents(max_exclusion * base_rate)
        base_daily = _cents(base_annual / days_in_year)
        ln["32"] = base_annual if full_year else _cents(base_daily * days)
        ln["33"] = ln["30"] - ln["32"]
        housing_amount = positive(ln["33"])
        if housing_amount > 0:
            if ln["19"] == 0:
                # "If all of your foreign earned income (Part IV) is self-employment income, skip
                # lines 34 and 35 and enter zero on line 36."
                ln["36"] = ZERO
            else:
                provided = facts.employer_provided_amounts
                ln["34"] = w(provided if provided is not None else facts.foreign_wages)
                ln["35"] = _decimal_line(ln["34"], ln["27"])
                ln["36"] = min(_cents(housing_amount * ln["35"]), ln["34"])
            housing_exclusion = ln["36"]
        trace.append(
            TraceEntry(
                step=f"{step}_housing",
                description=(
                    "Part VI: housing amount = min(expenses, limit) - base amount "
                    f"({base_rate:.0%} of the maximum exclusion"
                    f"{'' if full_year else f', ${base_daily} a day'}); the employer-provided "
                    "share is excluded"
                ),
                rules={
                    "federal.feie.max_exclusion": show(max_exclusion),
                    "federal.feie.housing_base_pct_of_exclusion": show(base_rate),
                    **limit_rules,
                },
                lines={
                    k: ln[k]
                    for k in ("28", "29b", "30", "31", "32", "33", "34", "35", "36")
                    if k in ln
                },
            )
        )

    # --- Part VII: foreign earned income exclusion (lines 37-42) ---------------------------------
    exclusion = ZERO
    if facts.elect_exclusion:
        ln["37"] = max_exclusion
        ln["38"] = Decimal(days)
        ln["39"] = ONE if full_year else _decimal_line(Decimal(days), Decimal(days_in_year))
        ln["40"] = _cents(ln["37"] * ln["39"])
        ln["41"] = ln["27"] - housing_exclusion
        ln["42"] = positive(min(ln["40"], ln["41"]))
        exclusion = ln["42"]
        trace.append(
            TraceEntry(
                step=f"{step}_exclusion",
                description=(
                    "Part VII: the smaller of the maximum exclusion prorated by qualifying days "
                    "and foreign earned income less the housing exclusion"
                ),
                rules={"federal.feie.max_exclusion": show(max_exclusion)},
                lines={k: ln[k] for k in ("37", "38", "39", "40", "41", "42")},
            )
        )

    # --- Part VIII: total exclusions (lines 43-45) -----------------------------------------------
    ln["43"] = housing_exclusion + exclusion
    ln["44"] = min(w(facts.deductions_allocable_to_excluded_income), ln["43"])
    ln["45"] = ln["43"] - ln["44"]
    niit_share = _cents(ln["44"] * exclusion / ln["43"]) if ln["43"] > 0 else ZERO

    # --- Part IX: housing deduction (lines 46-50) ------------------------------------------------
    deduction = carryforward = ZERO
    if facts.elect_housing and housing_amount > housing_exclusion and ln["27"] > ln["43"]:
        ln["46"] = housing_amount - housing_exclusion
        ln["47"] = ln["27"] - ln["43"]
        ln["48"] = min(ln["46"], ln["47"])
        ln["49"] = ZERO  # carryover from the prior year: not modelled
        ln["50"] = ln["48"] + ln["49"]
        deduction = ln["50"]
        carryforward = ln["46"] - ln["48"]
        trace.append(
            TraceEntry(
                step=f"{step}_housing_deduction",
                description=(
                    "Part IX: housing amount not excluded, limited to foreign earned income less "
                    "both exclusions; the excess carries to next year only (carryover not modelled)"
                ),
                lines={k: ln[k] for k in ("46", "47", "48", "49", "50")},
            )
        )
    trace.append(
        TraceEntry(
            step=f"{step}_total",
            description="Part VIII: exclusions less deductions allocable to excluded income",
            lines={"43": ln["43"], "44": ln["44"], "45": ln["45"], "44_feie_share": niit_share},
        )
    )

    return Form2555Result(
        owner=facts.owner,
        eligible=True,
        qualifying_days=days,
        days_in_tax_year=days_in_year,
        lines=ln,
        housing_exclusion=housing_exclusion,
        foreign_earned_income_exclusion=exclusion,
        total_exclusion=ln["45"],
        housing_deduction=deduction,
        housing_deduction_carryforward=carryforward,
        niit_magi_addback=exclusion - niit_share,
        trace=trace,
    )
