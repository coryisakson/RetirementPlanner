"""Shared pieces of the federal tax core: rounding, rule access, trace records.

Rounding (Form 1040 instructions, "Rounding Off to Whole Dollars"): amounts entered on a form line
are whole dollars, 50 cents and up rounding up. Worksheet products (rate x amount) keep their cents
until the worksheet's result is entered on a form line; see each function's docstring for where.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pydantic import BaseModel, ConfigDict

from planner_engine.rules.models import Leaf
from planner_engine.rules.requirements import BlockedValue, RulesBlockedError

ZERO = Decimal(0)
ONE_DOLLAR = Decimal(1)


def whole_dollars(amount: Decimal) -> Decimal:
    """Round to whole dollars, half up ($1.39 -> $1, $2.50 -> $3), as the IRS instructions say."""
    return amount.quantize(ONE_DOLLAR, rounding=ROUND_HALF_UP)


def positive(amount: Decimal) -> Decimal:
    """'If zero or less, enter -0-'."""
    return amount if amount > 0 else ZERO


def need[T](leaf: Leaf[T], path: str, tax_year: int, needed_by: str) -> T:
    """Return a rule value, or raise the loader's run-blocking error if it is still null."""
    if leaf.value is None:
        raise RulesBlockedError(tax_year, [BlockedValue(path, leaf.todo or "", needed_by)])
    return leaf.value


class Frozen(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class TraceEntry(Frozen):
    """One rule firing for the 'show the math' UI.

    `rules` maps a rule path in `rules/<year>.yaml` to the value used; `lines` maps a worksheet or
    form line to its amount.
    """

    step: str
    description: str
    rules: dict[str, str] = {}
    lines: dict[str, Decimal] = {}


class NearThreshold(Frozen):
    """A threshold the household's amount is within the configured margin of."""

    rule: str
    label: str
    threshold: Decimal
    amount: Decimal

    @property
    def distance(self) -> Decimal:
        """Positive when the amount is above the threshold."""
        return self.amount - self.threshold


def show(value: Any) -> str:
    """Render a rule value for a trace entry."""
    if isinstance(value, BaseModel):
        return str(value.model_dump(mode="json"))
    return str(value)
