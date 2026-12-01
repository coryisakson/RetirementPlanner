"""Exchange-rate paths: US dollars per unit of a local currency, per year.

Same shape as `ReturnPath`: a fixed path, and (step 12) `PathFxPath`, which moves the fixed
rates by a Monte Carlo, historical or stress path's yearly exchange-rate changes and records it
in `label`. Rates are user assumptions, not rule values.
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


class FxChanges(Protocol):
    @property
    def label(self) -> str: ...

    def fx_rate_change(self, year: int) -> Decimal | None: ...


class PathFxPath:
    """The fixed rates in the start year, then moved by each earlier year's change in US dollars
    per unit (the same change for every non-USD currency; a None year is no change)."""

    def __init__(self, base: FixedFxPath, changes: FxChanges, start_year: int) -> None:
        self.base = base
        self.changes = changes
        self.start_year = start_year
        self._factor: list[Decimal] = [Decimal(1)]

    @property
    def label(self) -> str:
        return f"{self.base.label} moved by {self.changes.label}"

    def factor(self, year: int) -> Decimal:
        k = year - self.start_year
        if k < 0:
            raise ValueError(f"no exchange rate before {self.start_year}")
        while len(self._factor) <= k:
            c = self.changes.fx_rate_change(self.start_year + len(self._factor) - 1)
            self._factor.append(self._factor[-1] * (1 + (c or Decimal(0))))
        return self._factor[k]

    def usd_per_unit(self, year: int, currency: str) -> Decimal:
        rate = self.base.usd_per_unit(year, currency)
        if currency == "USD":
            return rate
        return (rate * self.factor(year)).quantize(Decimal("0.000001"))


__all__ = ["FixedFxPath", "FxChanges", "FxPath", "MissingFxRate", "PathFxPath"]
