"""Household asset allocation (step 12b): an overall stock share, an optional glide path to the
retirement date, and where the stocks sit (asset location). Asset-class level only.

`AllocationPlan` on a scenario replaces each account's stock/bond split every year; the cash and
real-estate weights of each account's own mix stay as entered, and cash accounts are untouched.
Without a plan (the default) every account keeps its own mix, exactly as before.

- Share: stocks / (stocks + bonds) of the household's invested money. With
  `retirement_stock_share` the share moves in a straight line from `stock_share` in the first
  projection year to `retirement_stock_share` in `retirement_year` (the first year nobody
  works), and stays there after.
- Placement "uniform": every account holds the year's share.
- Placement "tax_efficient": the household's stock dollars (share x the stock-and-bond money of
  all accounts at the start of the year) fill tax-free accounts first (Roth IRA, HSA), then
  taxable brokerage, then tax-deferred accounts (traditional IRA, 401(k)/403(b)/457(b)); bonds
  take the rest, so they sit in tax-deferred accounts first. An employer plan counts as
  tax-deferred whatever its Roth sub-balance (the engine holds one mix per account).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from planner_engine.accounts.models import Account
from planner_engine.accounts.money import ZERO, Share
from planner_engine.markets.returns import AssetClass
from planner_engine.tax.common import Frozen

Placement = Literal["uniform", "tax_efficient"]
PLACEMENT_LABELS: dict[Placement, str] = {
    "uniform": "same stock/bond split in every account",
    "tax_efficient": "stocks in Roth/HSA first, then taxable, bonds in pre-tax first",
}
# Fill order of stock dollars under "tax_efficient" (lower first).
_STOCK_ORDER: dict[str, int] = {
    "roth_ira": 0,
    "hsa": 0,
    "taxable": 1,
    "traditional_ira": 2,
    "employer_plan": 2,
}


class AllocationPlan(Frozen):
    stock_share: Share
    retirement_stock_share: Share | None = None  # None: no glide, `stock_share` every year
    placement: Placement = "uniform"
    # Glide end year; None: the first year nobody in the household works (set by the projection).
    retirement_year: Annotated[int, Field(ge=1900, le=9999)] | None = None

    def share(self, year: int, start_year: int, retirement_year: int) -> Decimal:
        end = self.retirement_stock_share
        if end is None or year >= retirement_year:
            return end if end is not None else self.stock_share
        if year <= start_year or retirement_year <= start_year:
            return self.stock_share
        frac = Decimal(year - start_year) / Decimal(retirement_year - start_year)
        return self.stock_share + (end - self.stock_share) * frac

    def describe(self) -> str:
        if self.retirement_stock_share is None:
            mix = f"{self.stock_share:.0%} stocks"
        else:
            mix = (
                f"glide {self.stock_share:.0%} -> {self.retirement_stock_share:.0%} stocks by "
                "the retirement date"
            )
        return f"{mix}; {PLACEMENT_LABELS[self.placement]}"


def household_stock_share(
    accounts: Sequence[Account], mixes: Mapping[str, Mapping[AssetClass, Decimal]]
) -> Decimal:
    """Stocks / (stocks + bonds) over the invested (non-cash) accounts, by balance."""
    stocks = bonds = ZERO
    for a in accounts:
        if a.kind == "cash" or a.total <= 0:
            continue
        mix = mixes.get(a.id, {})
        stocks += a.total * mix.get("stocks", ZERO)
        bonds += a.total * mix.get("bonds", ZERO)
    return stocks / (stocks + bonds) if stocks + bonds > 0 else ZERO


def _with_share(
    mix: Mapping[AssetClass, Decimal], stocks_weight: Decimal
) -> dict[AssetClass, Decimal]:
    sb = mix.get("stocks", ZERO) + mix.get("bonds", ZERO)
    out: dict[AssetClass, Decimal] = {c: w for c, w in mix.items() if c not in ("stocks", "bonds")}
    out["stocks"] = stocks_weight
    out["bonds"] = sb - stocks_weight
    return out


def year_mixes(
    share: Decimal,
    placement: Placement,
    accounts: Sequence[Account],
    mixes: Mapping[str, Mapping[AssetClass, Decimal]],
) -> dict[str, dict[AssetClass, Decimal]]:
    """Each non-cash account's mix for a year with household stock share `share`, from the
    start-of-year balances. Weights still sum to the account's own total (1)."""
    out: dict[str, dict[AssetClass, Decimal]] = {}
    invested = [a for a in accounts if a.kind != "cash" and a.id in mixes]
    if placement == "uniform":
        for a in invested:
            mix = mixes[a.id]
            sb = mix.get("stocks", ZERO) + mix.get("bonds", ZERO)
            out[a.id] = _with_share(mix, sb * share)
        return out
    sb_dollars = {
        a.id: max(a.total, ZERO)
        * (mixes[a.id].get("stocks", ZERO) + mixes[a.id].get("bonds", ZERO))
        for a in invested
    }
    left = share * sum(sb_dollars.values(), ZERO)
    order = sorted(enumerate(invested), key=lambda t: (_STOCK_ORDER.get(t[1].kind, 2), t[0]))
    for _, a in order:
        mix = mixes[a.id]
        sb = mix.get("stocks", ZERO) + mix.get("bonds", ZERO)
        if a.total <= 0:
            out[a.id] = _with_share(mix, sb * share)  # empty now: the household share
            continue
        put = min(sb_dollars[a.id], left)
        left -= put
        out[a.id] = _with_share(mix, put / a.total)
    return out


__all__ = [
    "PLACEMENT_LABELS",
    "AllocationPlan",
    "Placement",
    "household_stock_share",
    "year_mixes",
]
