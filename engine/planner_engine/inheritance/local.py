"""Inheritance tax of the location profile in force in the death year, per recipient.

Per recipient (an heir, or the surviving spouse at a first death): received in local currency (at
the year's FX) - personal exemption - extra exemption, not below 0; the rate comes from the
band table column of the relationship's tax class (`whole_amount` or `marginal`, see
`InheritanceTax`). Values are the profile's, not indexed. A profile with no inheritance section
adds nothing; a null value blocks this computation only (`RulesBlockedError` from `need`).
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.inheritance.models import LocalInheritanceLine
from planner_engine.locations.models import InheritanceBand, LocationProfile
from planner_engine.locations.tax import need


def _band_tax(
    taxable: Decimal, bands: tuple[InheritanceBand, ...], tax_class: str, method: str
) -> tuple[Decimal, Decimal | None]:
    """(tax, rate of the top band reached) in local currency."""
    if taxable <= 0 or not bands:
        return ZERO, None
    if method == "whole_amount":
        band = next((b for b in bands if b.up_to is None or taxable <= b.up_to), bands[-1])
        whole = band.rates[tax_class]
        return cents(taxable * whole), whole
    tax = ZERO
    lower = ZERO
    top_rate: Decimal | None = None
    for b in bands:
        top = b.up_to
        part = (min(taxable, top) if top is not None else taxable) - lower
        if part <= 0:
            break
        top_rate = b.rates[tax_class]
        tax += part * top_rate
        if top is None:
            break
        lower = top
    return cents(tax), top_rate


def local_inheritance_tax(
    profile: LocationProfile,
    year: int,
    recipient_id: str,
    relationship: str,
    received_usd: Decimal,
    usd_per_unit: Decimal,
) -> LocalInheritanceLine | None:
    """The profile's inheritance tax on one recipient's share; None when the profile has none."""
    inh = profile.inheritance
    if inh is None:
        return None
    why = f"inheritance tax at {profile.name or profile.id}"
    bands = need(inh.bands, profile, "inheritance.bands", year, why)
    if not bands:
        return LocalInheritanceLine(
            heir_id=recipient_id,
            relationship=relationship,
            tax_class=None,
            received_local=cents(received_usd / usd_per_unit),
            exemption_local=ZERO,
            taxable_local=ZERO,
            rate=None,
            tax_local=ZERO,
            tax=ZERO,
        )
    i, cls = next(
        ((i, c) for i, c in enumerate(inh.exemptions) if c.relationship == relationship),
        (None, None),
    )
    if cls is None or i is None or cls.tax_class is None:
        raise ValueError(
            f"location {profile.id}: no inheritance tax class for relationship {relationship!r} "
            "(add it under inheritance.exemptions)"
        )
    exemption = need(cls.exemption, profile, f"inheritance.exemptions[{i}].exemption", year, why)
    extra = (
        need(
            cls.extra_exemption, profile, f"inheritance.exemptions[{i}].extra_exemption", year, why
        )
        if cls.extra_exemption is not None
        else ZERO
    )
    if any(cls.tax_class not in b.rates for b in bands):
        raise ValueError(f"location {profile.id}: bands have no rate for class {cls.tax_class!r}")
    received = cents(received_usd / usd_per_unit)
    taxable = max(received - exemption - extra, ZERO)
    tax_local, rate = _band_tax(taxable, bands, cls.tax_class, inh.method)
    return LocalInheritanceLine(
        heir_id=recipient_id,
        relationship=relationship,
        tax_class=cls.tax_class,
        received_local=received,
        exemption_local=exemption + extra,
        taxable_local=taxable,
        rate=rate,
        tax_local=tax_local,
        tax=cents(tax_local * usd_per_unit),
    )


__all__ = ["local_inheritance_tax"]
