"""Typed input for one household-year of federal income tax."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Self

from pydantic import Field, model_validator

from planner_engine.rules.models import FilingStatus
from planner_engine.tax.common import Frozen

Amount = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]
SignedAmount = Annotated[Decimal, Field(allow_inf_nan=False)]


class Person(Frozen):
    """A taxpayer or spouse.

    `age` is the age at the end of the tax year. The caller applies the IRS rule that a person is
    treated as reaching an age the day before the birthday (so a January 1 birthday counts for the
    year before); Form 1040 line 12d states it as "born before January 2, 1961" for 2025.
    """

    age: Annotated[int, Field(ge=0, le=130)]
    blind: bool = False
    has_valid_ssn: bool = True


class TaxInput(Frozen):
    """Everything the federal tax core reads, in dollars (Decimal; cents allowed).

    Each amount is rounded to whole dollars when it is entered on its Form 1040 line.
    """

    filing_status: FilingStatus
    taxpayer: Person
    spouse: Person | None = None  # required for, and only used with, a joint return
    # Married filing separately: lived with the spouse at any time in the year (Pub. 915).
    mfs_lived_with_spouse: bool = False

    wages: Amount = Decimal(0)  # line 1z
    taxable_interest: Amount = Decimal(0)  # line 2b
    tax_exempt_interest: Amount = Decimal(0)  # line 2a
    ordinary_dividends: Amount = Decimal(0)  # line 3b, includes qualified dividends
    qualified_dividends: Amount = Decimal(0)  # line 3a
    short_term_capital_gain: SignedAmount = Decimal(0)  # Schedule D line 7 (net)
    long_term_capital_gain: SignedAmount = Decimal(0)  # Schedule D line 15 (net, incl. CG dists)
    # Taxable pensions, annuities, IRA and 401(k) distributions (lines 4b and 5b), excluding
    # Roth conversions, which are given separately (also line 4b / 5b).
    retirement_distributions: Amount = Decimal(0)
    roth_conversions: Amount = Decimal(0)  # taxable amount converted
    social_security_benefits: Amount = Decimal(0)  # line 6a: box 5 of all SSA-1099 / RRB-1099
    # Schedule 1 lines 11-20, 23 and 25 (Pub. 915 Worksheet 1 line 7 subtracts these).
    adjustments: Amount = Decimal(0)
    itemized_deductions: Amount | None = None  # Schedule A total, if itemizing is possible
    # Form 2555 lines 45 and 50 (foreign earned income + housing exclusion), net of the
    # deductions disallowed because they relate to excluded income (FEITW line 2b).
    foreign_earned_income_exclusion: Amount = Decimal(0)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        joint = self.filing_status is FilingStatus.MFJ
        if joint and self.spouse is None:
            raise ValueError("a joint return needs the spouse")
        if not joint and self.spouse is not None:
            raise ValueError("spouse is only given for a joint return")
        if self.mfs_lived_with_spouse and self.filing_status is not FilingStatus.MFS:
            raise ValueError("mfs_lived_with_spouse applies to married filing separately only")
        if self.qualified_dividends > self.ordinary_dividends:
            raise ValueError(
                "qualified dividends are part of, so cannot exceed, ordinary dividends"
            )
        if self.foreign_earned_income_exclusion > self.wages:
            raise ValueError("foreign earned income exclusion cannot exceed wages")
        return self

    @property
    def persons(self) -> tuple[Person, ...]:
        return (self.taxpayer,) if self.spouse is None else (self.taxpayer, self.spouse)
