"""Cents arithmetic for account balances: `Decimal` dollars quantized to the cent."""

from __future__ import annotations

from collections.abc import Sequence
from decimal import ROUND_HALF_UP, ROUND_UP, Decimal
from typing import Annotated

from pydantic import Field

ZERO = Decimal("0.00")
CENT = Decimal("0.01")

# A non-negative amount in dollars with at most two decimal places.
Cents = Annotated[Decimal, Field(ge=0, allow_inf_nan=False, decimal_places=2)]
# A signed amount (earnings and gains can be negative after a loss).
SignedCents = Annotated[Decimal, Field(allow_inf_nan=False, decimal_places=2)]
# A growth or yield rate as a fraction (0.05 = 5%); a return of -100% empties the account.
Rate = Annotated[Decimal, Field(ge=-1, le=10, allow_inf_nan=False)]
Share = Annotated[Decimal, Field(ge=0, le=1, allow_inf_nan=False)]


def cents(amount: Decimal) -> Decimal:
    """Round half up to the cent."""
    return amount.quantize(CENT, rounding=ROUND_HALF_UP)


def cents_up(amount: Decimal) -> Decimal:
    """Round up to the cent (a required amount is met only when the full amount is taken)."""
    return amount.quantize(CENT, rounding=ROUND_UP)


def split_pro_rata(amount: Decimal, weights: Sequence[Decimal]) -> list[Decimal]:
    """Split `amount` (cents) in proportion to non-negative `weights`; the parts sum exactly.

    Each part is rounded to the cent and the last weighted part takes the rounding remainder.
    """
    total = sum(weights, ZERO)
    if total <= 0:
        if amount:
            raise ValueError("cannot split a non-zero amount over zero weights")
        return [ZERO for _ in weights]
    parts = [cents(amount * w / total) for w in weights]
    last = max(i for i, w in enumerate(weights) if w > 0)
    parts[last] += amount - sum(parts, ZERO)
    return parts
