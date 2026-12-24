"""Return models.

Two layers:
- `ReturnPath`: one path of annual total returns per asset class ("what did stocks return in
  2031?"). `FixedReturnPath` is the same every year. `YearlyPath` (step 12) holds one value per
  year and may also carry the year's inflation and exchange-rate change; Monte Carlo, historical
  replay, bootstrap and stress tests all produce it, recording the seed, start year or scenario
  in `label`.
- `AccountReturns`: the rate the one-year step applies to one account in one year. `MixReturns`
  blends a `ReturnPath` by each account's asset mix; `FixedReturns` sets rates per account or
  account kind directly (unit tests and simple runs).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Literal, Protocol

from planner_engine.accounts.models import Account, AlternativeAccount
from planner_engine.markets.alt_returns import alt_return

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


@dataclass(frozen=True)
class YearlyPath:
    """One value per year from `start_year`: asset-class returns, and optionally the year's
    inflation and the change in US dollars per unit of local currency (None: the scenario's
    fixed assumption that year).

    Inflation in year t raises prices from year t + 1 (the start year's index is 1); the
    exchange-rate change in year t applies to the rate from year t + 1. Returns in year t grow
    balances during year t.
    """

    label: str
    start_year: int
    rates: tuple[Mapping[AssetClass, Decimal], ...]
    inflation: tuple[Decimal | None, ...] = ()
    fx_change: tuple[Decimal | None, ...] = ()
    origin_year: int | None = None  # historical replay: the dataset year the path starts at
    # Monte Carlo only: key of the independent noise alternative holdings draw on this path.
    alt_noise_key: str | None = None

    def __post_init__(self) -> None:
        n = len(self.rates)
        if self.inflation and len(self.inflation) != n:
            raise ValueError("inflation needs one value per year of returns")
        if self.fx_change and len(self.fx_change) != n:
            raise ValueError("fx_change needs one value per year of returns")
        for r in self.rates:
            if any(c not in r for c in ASSET_CLASSES):
                raise ValueError("each year needs a return for every asset class")
            if any(v < -1 for v in r.values()):
                raise ValueError("a return below -100% is not possible")
        if any(v is not None and v <= -1 for v in (*self.inflation, *self.fx_change)):
            raise ValueError("inflation and exchange-rate changes must be above -100%")

    @property
    def end_year(self) -> int:
        return self.start_year + len(self.rates) - 1

    def _i(self, year: int) -> int:
        i = year - self.start_year
        if not 0 <= i < len(self.rates):
            raise ValueError(
                f"{self.label}: no returns for {year} (path covers {self.start_year}-"
                f"{self.end_year})"
            )
        return i

    def returns(self, year: int) -> Mapping[AssetClass, Decimal]:
        return self.rates[self._i(year)]

    def inflation_rate(self, year: int) -> Decimal | None:
        return self.inflation[self._i(year)] if self.inflation else None

    def fx_rate_change(self, year: int) -> Decimal | None:
        return self.fx_change[self._i(year)] if self.fx_change else None

    @property
    def has_inflation(self) -> bool:
        return any(v is not None for v in self.inflation)

    @property
    def has_fx(self) -> bool:
        return any(v is not None for v in self.fx_change)


class InflationIndex:
    """Price index of each year relative to the start year (1 in the start year).

    For a path without its own inflation this is exactly `(1 + assumption) ** years`, as every
    fixed-return run before step 12; with a `YearlyPath` it is the product of each earlier year's
    inflation (the assumption where the path has none).
    """

    def __init__(self, path: ReturnPath, assumption: Decimal, start_year: int) -> None:
        self.assumption = assumption
        self.start_year = start_year
        self.path = path if isinstance(path, YearlyPath) and path.has_inflation else None
        self._cache: list[Decimal] = [Decimal(1)]

    @property
    def stochastic(self) -> bool:
        return self.path is not None

    def rate(self, year: int) -> Decimal:
        """Inflation during `year` (raising the next year's prices)."""
        if self.path is None:
            return self.assumption
        v = self.path.inflation_rate(year)
        return self.assumption if v is None else v

    def __call__(self, years: int) -> Decimal:
        if self.path is None:
            return (Decimal(1) + self.assumption) ** years
        while len(self._cache) <= years:
            k = len(self._cache) - 1
            self._cache.append(self._cache[-1] * (1 + self.rate(self.start_year + k)))
        return self._cache[years]


class AccountReturns(Protocol):
    def rate(self, year: int, account: Account) -> Decimal: ...


@dataclass(frozen=True)
class MixReturns:
    """An account's rate is its asset mix weighted by the path's asset-class returns.

    `overrides` (year -> mix) replaces every account's mix in that year: the bucket spending
    strategy holds the household's money as cash, bond and growth buckets. `by_account` (year ->
    account id -> mix) is a household allocation plan's mix for that year (step 12b); the
    buckets still take precedence."""

    path: ReturnPath
    mixes: Mapping[str, Mapping[AssetClass, Decimal]]  # account id -> weights summing to 1
    overrides: dict[int, Mapping[AssetClass, Decimal]] = field(default_factory=dict)
    by_account: dict[int, Mapping[str, Mapping[AssetClass, Decimal]]] = field(default_factory=dict)
    # Alternative holdings earn inflation + real return - holding cost (not an asset-class mix);
    # on a Monte Carlo path they also get independent annual noise (`alt_returns`).
    alt_inflation: Decimal = Decimal("0.025")
    # Account id -> a fixed return a year that replaces the mix (an account's `return_override`).
    fixed: Mapping[str, Decimal] = field(default_factory=dict)

    def mix(self, year: int, account_id: str) -> Mapping[AssetClass, Decimal]:
        return (
            self.overrides.get(year)
            or self.by_account.get(year, {}).get(account_id)
            or self.mixes[account_id]
        )

    def rate(self, year: int, account: Account) -> Decimal:
        if account.id in self.fixed:
            return self.fixed[account.id]
        if isinstance(account, AlternativeAccount):
            key = self.path.alt_noise_key if isinstance(self.path, YearlyPath) else None
            return alt_return(account, self.alt_inflation, key, year, noisy=key is not None)
        by_class = self.path.returns(year)
        mix = self.mix(year, account.id)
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
