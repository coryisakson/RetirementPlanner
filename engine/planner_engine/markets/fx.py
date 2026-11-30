"""Exchange-rate paths: US dollars per unit of a local currency, per year.

Same shape as `ReturnPath`: a fixed path now; Monte Carlo and historical FX paths (step 12)
implement the same interface and record their seed or start year in `label`. Rates are user
assumptions, not rule values.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol


class MissingFxRate(ValueError):
    def __init__(self, currency: str) -> None:
        super().__init__(
            f"no exchange rate for {currency}: enter US dollars per {currency} in the scenario "
            "assumptions (fx)"
        )
        self.currency = currency


class FxPath(Protocol):
    @property
    def label(self) -> str: ...

    def usd_per_unit(self, year: int, currency: str) -> Decimal: ...


@dataclass(frozen=True)
class FixedFxPath:
    """The same rate every year. USD is always 1."""

    rates: Mapping[str, Decimal] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if any(r <= 0 for r in self.rates.values()):
            raise ValueError("exchange rates must be positive")

    @property
    def label(self) -> str:
        parts = ", ".join(f"{c} {r} USD" for c, r in sorted(self.rates.items()))
        return f"fixed FX ({parts})" if parts else "fixed FX (USD only)"

    def usd_per_unit(self, year: int, currency: str) -> Decimal:
        if currency == "USD":
            return Decimal(1)
        if currency not in self.rates:
            raise MissingFxRate(currency)
        return self.rates[currency]


__all__ = ["FixedFxPath", "FxPath", "MissingFxRate"]
