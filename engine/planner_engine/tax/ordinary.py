"""Ordinary income tax: bracket formula, Tax Table and the choice between them (line 16)."""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from planner_engine.rules.models import Bracket, FilingStatus, TaxRules, TaxTable
from planner_engine.tax.common import ZERO, need, whole_dollars


def bracket_tax(amount: Decimal, brackets: Sequence[Bracket]) -> Decimal:
    """Exact tax on `amount` by the rate schedule (the Tax Computation Worksheet). Keeps cents."""
    tax = ZERO
    for i, bracket in enumerate(brackets):
        if amount <= bracket.over:
            break
        top = brackets[i + 1].over if i + 1 < len(brackets) else amount
        tax += (min(amount, top) - bracket.over) * bracket.rate
    return tax


def tax_table_row(amount: Decimal, table: TaxTable) -> tuple[Decimal, Decimal]:
    """The `(at_least, less_than)` Tax Table row holding `amount` (below the cut-off)."""
    for band in table.bands:
        if band.at_least <= amount < band.less_than:
            start = band.at_least + ((amount - band.at_least) // band.width) * band.width
            return start, start + band.width
    raise ValueError(f"{amount} is outside the Tax Table")


def tax_table_tax(amount: Decimal, brackets: Sequence[Bracket], table: TaxTable) -> Decimal:
    """Tax Table amount: bracket tax on the row's midpoint, rounded half up to whole dollars."""
    start, end = tax_table_row(amount, table)
    return whole_dollars(bracket_tax((start + end) / 2, brackets))


def ordinary_brackets(rules: TaxRules, status: FilingStatus) -> list[Bracket]:
    path = "federal.ordinary_brackets"
    table = need(rules.federal.ordinary_brackets, path, rules.tax_year, "federal_income_tax")
    return table.get(status)


def regular_tax(amount: Decimal, status: FilingStatus, rules: TaxRules) -> Decimal:
    """'Figure the tax' on an amount as Form 1040 line 16 says.

    Below the Tax Table cut-off ($100,000 in 2026) the Tax Table amount (whole dollars); at or above
    it the Tax Computation Worksheet, which is the exact bracket formula (cents kept here; the
    caller rounds when the result reaches a form line). Zero or less has no tax.
    """
    if amount <= 0:
        return ZERO
    brackets = ordinary_brackets(rules, status)
    table = need(rules.federal.tax_table, "federal.tax_table", rules.tax_year, "federal_income_tax")
    if amount < table.use_below:
        return tax_table_tax(amount, brackets, table)
    return bracket_tax(amount, brackets)


def bracket_rate(amount: Decimal, brackets: Sequence[Bracket]) -> Decimal:
    """Rate of the bracket the last dollar of `amount` falls in (0 when there is no income).

    Brackets apply to income *over* their start, so an amount exactly at a bracket start is still
    in the lower bracket.
    """
    if amount <= 0:
        return ZERO
    rate = brackets[0].rate
    for bracket in brackets:
        if amount > bracket.over:
            rate = bracket.rate
    return rate
