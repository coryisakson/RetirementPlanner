"""Typed input for one household-year of federal income tax."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Self

from pydantic import Field, model_validator

from planner_engine.rules.models import FilingStatus
from planner_engine.tax.common import Frozen
from planner_engine.tax.feie.form2555 import Form2555Input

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

    wages: Amount = Decimal(0)  # line 1z, including foreign wages
    # Schedule 1 line 3 net business income, including foreign self-employment income. Income
    # tax only: self-employment tax and its deduction are not modelled.
    self_employment_income: Amount = Decimal(0)
    taxable_interest: Amount = Decimal(0)  # line 2b
    tax_exempt_interest: Amount = Decimal(0)  # line 2a
    ordinary_dividends: Amount = Decimal(0)  # line 3b, includes qualified dividends
    qualified_dividends: Amount = Decimal(0)  # line 3a
    short_term_capital_gain: SignedAmount = Decimal(0)  # Schedule D line 7 (net)
    long_term_capital_gain: SignedAmount = Decimal(0)  # Schedule D line 15 (net, incl. CG dists)
    # Schedule D 28% rate gain: long-term gain on collectibles (metals, art, antiques, a metals
    # trust), net (a loss nets against other long-term gain). Taxed at the ordinary rates but at
    # most the 28% in `federal.collectibles_max_rate`; net investment income too.
    collectible_gain: SignedAmount = Decimal(0)
    # Taxable pensions, annuities, IRA and 401(k) distributions (lines 4b and 5b), excluding
    # Roth conversions, which are given separately (also line 4b / 5b).
    retirement_distributions: Amount = Decimal(0)
    roth_conversions: Amount = Decimal(0)  # taxable amount converted
    social_security_benefits: Amount = Decimal(0)  # line 6a: box 5 of all SSA-1099 / RRB-1099
    # Schedule 1 lines 11-20, 23 and 25 (Pub. 915 Worksheet 1 line 7 subtracts these).
    adjustments: Amount = Decimal(0)
    itemized_deductions: Amount | None = None  # Schedule A total, if itemizing is possible
    # Either the facts for each person's Form 2555 (computed by `form_2555`) ...
    foreign_earned_income: tuple[Form2555Input, ...] = ()
    # ... or a precomputed exclusion (treated as Form 2555 line 42 = line 45, no housing).
    foreign_earned_income_exclusion: Amount = Decimal(0)
    # Foreign Earned Income Tax Worksheet line 2b: itemized deductions or exclusions that could not
    # be claimed because they relate to excluded income. Give `itemized_deductions` without them.
    feie_disallowed_itemized_deductions: Amount = Decimal(0)
    # Schedule 1 line 5 (Schedule E) net rental real estate income after the passive-loss rules:
    # negative is the loss allowed this year. Not earned income; net investment income for NIIT.
    rental_income: SignedAmount = Decimal(0)
    # Unrecaptured section 1250 gain (depreciation taken on a sold rental), up to a 25% maximum
    # rate under IRC 1(h)(1)(E). The engine has no preferential slice for it: it is taxed here as
    # ordinary income (an overstatement where the 25% cap would bind). Net investment income too.
    unrecaptured_section_1250_gain: Amount = Decimal(0)
    # Form 5329 Part I line 3: early distributions (including Roth conversion amounts distributed
    # within their 5-year period) that no exception covers. The 10% rate comes from the rules.
    early_distributions_subject_to_additional_tax: Amount = Decimal(0)
    # 72(t)(4) recapture for a modified SEPP series, already in dollars (deferral-period interest
    # not included); reported with the additional tax on Schedule 2 line 8.
    sepp_recapture_tax: Amount = Decimal(0)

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
        if self.foreign_earned_income:
            if self.foreign_earned_income_exclusion:
                raise ValueError(
                    "give foreign_earned_income facts or a precomputed exclusion, not both"
                )
            owners = [f.owner for f in self.foreign_earned_income]
            if len(set(owners)) != len(owners):
                raise ValueError("one Form 2555 per person")
            if "spouse" in owners and not joint:
                raise ValueError("a spouse's Form 2555 belongs on a joint return")
            if sum(f.foreign_wages for f in self.foreign_earned_income) > self.wages:
                raise ValueError("foreign wages are part of, so cannot exceed, wages")
            foreign_se = sum(f.foreign_self_employment_income for f in self.foreign_earned_income)
            if foreign_se > self.self_employment_income:
                raise ValueError(
                    "foreign self-employment income is part of, so cannot exceed, "
                    "self_employment_income"
                )
        return self

    @property
    def persons(self) -> tuple[Person, ...]:
        return (self.taxpayer,) if self.spouse is None else (self.taxpayer, self.spouse)
