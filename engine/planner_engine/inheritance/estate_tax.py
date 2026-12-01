"""US federal estate tax (IRC 2001, 2010, 2056).

tax = tentative tax on (taxable estate + adjusted taxable gifts) - credit, not below 0, where the
credit is the tentative tax on the applicable exclusion amount (basic exclusion + the deceased
spousal unused exclusion, DSUE, of a first spouse whose executor elected portability).
Taxable estate = gross estate - debts - marital deduction (2056(a): what passes to a US-citizen
surviving spouse). Gift tax paid on the adjusted taxable gifts is taken as 0 (gifts within the
exclusion). State death taxes, charitable and other deductions are not modelled.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.inheritance.models import EstateTaxResult
from planner_engine.rules.models import Bracket, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import TraceEntry, show


def tentative_tax(amount: Decimal, schedule: list[Bracket]) -> Decimal:
    """IRC 2001(c) on `amount`: each rate on the part of the amount above its bracket start."""
    if amount <= 0:
        return ZERO
    tax = ZERO
    for i, b in enumerate(schedule):
        top = schedule[i + 1].over if i + 1 < len(schedule) else None
        if amount <= b.over:
            break
        part = (min(amount, top) if top is not None else amount) - b.over
        tax += part * b.rate
    return cents(tax)


def federal_estate_tax(
    rules: TaxRules,
    *,
    gross_estate: Decimal,
    debts: Decimal = ZERO,
    marital_deduction: Decimal = ZERO,
    adjusted_taxable_gifts: Decimal = ZERO,
    dsue: Decimal = ZERO,
) -> EstateTaxResult:
    """Federal estate tax for a decedent dying in `rules.tax_year`."""
    check_runnable(rules, [Feature.ESTATE_TAX])
    et = rules.federal.estate_tax
    schedule = et.rate_schedule.value
    basic = et.basic_exclusion_amount.value
    assert schedule is not None and basic is not None
    taxable = max(gross_estate - debts - marital_deduction, ZERO)
    tentative = tentative_tax(taxable + adjusted_taxable_gifts, schedule)
    applicable = basic + dsue
    credit = tentative_tax(applicable, schedule)
    tax = max(tentative - credit, ZERO)
    # DSUE (2010(c)(4)): the lesser of the basic exclusion and the exclusion this estate left
    # unused (applicable exclusion of a first decedent = their basic exclusion, no DSUE in).
    unused = max(min(basic, applicable - taxable - adjusted_taxable_gifts), ZERO)
    trace = TraceEntry(
        step="estate_tax",
        description="Federal estate tax: tentative tax (2001(c)) on taxable estate + adjusted "
        "taxable gifts, less the credit = tentative tax on the applicable exclusion (2010: basic "
        "exclusion + DSUE); taxable estate = gross - debts - marital deduction (2056)",
        rules={
            "federal.estate_tax.basic_exclusion_amount": show(basic),
            "federal.estate_tax.rate_schedule": "18% ... 40% over $1,000,000 (2001(c))",
        },
        lines={
            "gross_estate": gross_estate,
            "debts": debts,
            "marital_deduction": marital_deduction,
            "taxable_estate": taxable,
            "adjusted_taxable_gifts": adjusted_taxable_gifts,
            "tentative_tax": tentative,
            "basic_exclusion": basic,
            "dsue": dsue,
            "applicable_exclusion": applicable,
            "credit": credit,
            "estate_tax": tax,
        },
    )
    return EstateTaxResult(
        gross_estate=gross_estate,
        debts=debts,
        marital_deduction=marital_deduction,
        taxable_estate=taxable,
        adjusted_taxable_gifts=adjusted_taxable_gifts,
        tentative_tax=tentative,
        basic_exclusion=basic,
        dsue=dsue,
        applicable_exclusion=applicable,
        credit=credit,
        tax=tax,
        unused_exclusion=unused,
        trace=trace,
    )


__all__ = ["federal_estate_tax", "tentative_tax"]
