"""The sale of the home or an owned property: price, selling costs, gain and the IRC 121 exclusion.

Pure arithmetic on the plan's sale settings; the tax on the gain is the year's ordinary federal and
local computation (`step_year`), which treats `taxable_gain` as long-term capital gain.

Simplifications (also in docs/KNOWN_GAPS.md):
- Basis is entered in start-year dollars and is NOT indexed; None means the start `value`.
- A loss is not deductible and is not carried over.
- The IRC 121 exclusion applies to a home that is the primary residence ($250,000, $500,000 on a
  joint return, from the rules); the 2-of-5-year ownership and use test, the partial exclusion and
  the 2-year surviving-spouse rule are not modelled. Properties never get the exclusion; IRC 1031
  exchanges are not modelled.
- Depreciation taken on a rental lowers the basis; that much of the gain (the unrecaptured
  section 1250 gain, IRC 1(h)(1)(E)) is taxed as ordinary income, NOT at the 25% maximum rate: the
  tax engine has no preferential slice, so it overstates the tax where 25% would bind.
- Foreign tax on the gain is not modelled; a home sold leaves the household with nowhere to live
  in the model (no replacement housing cost).
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.step import PropertySaleInput
from planner_engine.tax.common import need


def home_sale_exclusion(rules: TaxRules, status: FilingStatus) -> Decimal:
    check_runnable(rules, [Feature.PROPERTY_SALE])
    table = need(
        rules.federal.home_sale_exclusion,
        "federal.home_sale_exclusion",
        rules.tax_year,
        "property_sale",
    )
    return table.get(status)


def sale_of(
    *,
    id: str,
    label: str,
    account_id: str | None,
    reinvest_pct: Decimal = Decimal(1),
    price: Decimal,
    selling_cost_pct: Decimal,
    basis: Decimal,
    exclusion_cap: Decimal,
    depreciation_taken: Decimal = ZERO,
    notes: tuple[str, ...] = (),
) -> PropertySaleInput:
    """`exclusion_cap` is what IRC 121 allows this seller (0: none)."""
    costs = cents(price * selling_cost_pct)
    gain = price - costs - (basis - depreciation_taken)
    exclusion = min(max(gain, ZERO), exclusion_cap)
    # Unrecaptured section 1250 gain: the depreciation taken, up to the gain (a rental is never
    # a home, so no exclusion is taken off it). Taxed as ordinary income by the step.
    recapture = min(max(gain, ZERO) - exclusion, depreciation_taken)
    return PropertySaleInput(
        id=id,
        label=label,
        account_id=account_id,
        reinvest_pct=reinvest_pct,
        price=price,
        selling_costs=costs,
        basis=basis,
        exclusion=exclusion,
        depreciation_taken=depreciation_taken,
        gain=gain,
        recapture=recapture,
        taxable_gain=max(gain, ZERO) - exclusion - recapture,
        notes=notes,
    )
