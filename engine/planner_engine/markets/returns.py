"""Return models.

Two layers:
- `ReturnPath`: one path of annual total returns per asset class ("what did stocks return in
  2031?"). Fixed returns implement it now; historical replay and Monte Carlo (step 12) implement
  the same interface, each recording its seed or start year in `label`.
- `AccountReturns`: the rate the one-year step applies to one account in one year. `MixReturns`
  blends a `ReturnPath` by each account's asset mix; `FixedReturns` sets rates per account or
  account kind directly (unit tests and simple runs).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Literal, Protocol

from planner_engine.accounts.models import Account

AssetClass = Literal["stocks", "bonds", "cash", "real_estate"]
ASSET_CLASSES: tuple[AssetClass, ...] = ("stocks", "bonds", "cash", "real_estate")


class ReturnPath(Protocol):
    """Annual total return per asset class, as a fraction (0.06 = 6%), for each year."""

    @property
    def label(self) -> str: ...

    def returns(self, year: int) -> Mapping[AssetClass, Decimal]: ...


@dataclass(frozen=True)
class FixedReturnPath:
    """The same return for each asset class every year."""

    rates: Mapping[AssetClass, Decimal]

    def __post_init__(self) -> None:
        missing = [c for c in ASSET_CLASSES if c not in self.rates]
        if missing:
            raise ValueError(f"fixed returns need a rate for {', '.join(missing)}")
        if any(r < -1 for r in self.rates.values()):
            raise ValueError("a return below -100% is not possible")

    @property
    def label(self) -> str:
        parts = ", ".join(f"{c} {self.rates[c]}" for c in ASSET_CLASSES)
        return f"fixed ({parts})"

    def returns(self, year: int) -> Mapping[AssetClass, Decimal]:
        return self.rates


class AccountReturns(Protocol):
    def rate(self, year: int, account: Account) -> Decimal: ...


@dataclass(frozen=True)
class MixReturns:
    """An account's rate is its asset mix weighted by the path's asset-class returns."""

    path: ReturnPath
    mixes: Mapping[str, Mapping[AssetClass, Decimal]]  # account id -> weights summing to 1

    def rate(self, year: int, account: Account) -> Decimal:
        by_class = self.path.returns(year)
        mix = self.mixes[account.id]
        return sum((w * by_class[c] for c, w in mix.items()), Decimal(0))


@dataclass(frozen=True)
class FixedReturns:
    """The same rate every year: per account id, else by account kind, else `default`."""

    default: Decimal = Decimal(0)
    by_account: Mapping[str, Decimal] = field(default_factory=dict)
    by_kind: Mapping[str, Decimal] = field(default_factory=dict)

    def rate(self, year: int, account: Account) -> Decimal:
        if account.id in self.by_account:
            return self.by_account[account.id]
        return self.by_kind.get(account.kind, self.default)
