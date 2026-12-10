"""Rental real estate: net income, depreciation and the passive-loss limit. Pure arithmetic; the
tax itself is the year's federal computation (`TaxInput.rental_income`, Schedule E).

A property is rented while `rented` is set, `monthly_rent` is above 0 and it is not sold (the sale
year has no rent, like no property tax). With rent 0 nothing here applies and the property behaves
as before (no income, no property tax).

Simplifications (also in docs/KNOWN_GAPS.md):
- Net rental income = rent x 12 x (1 - vacancy) - expenses - property tax - depreciation. Rent
  grows with `rent_growth` (default inflation), expenses with inflation. Property tax is deducted
  here, so it is left out of the Schedule A SALT total.
- Depreciation: straight line over the recovery period in the rules (27.5 years), basis
  `depreciable_basis` or 80% of the purchase basis (or value: the building share). FULL-YEAR
  convention: a whole year's depreciation in every year of rental, including the first, with no
  mid-month proration; the last year takes what is left, and none follows. The plan starts the
  clock in its start year: depreciation taken before it is not known.
- Rental income is not earned income (no payroll tax, no IRA/401(k) wage base) and counts as net
  investment income for NIIT (a passive owner; no real-estate-professional exception).
- All rental properties form ONE passive activity. A net loss is allowed up to the IRC 469(i)
  allowance ($25,000, less 50% of MAGI over $100,000, from the rules); the rest is suspended in a
  running balance, used against later net rental income, and released in full in the year the last
  rented property is sold. MAGI is the PRIOR year's MAGI from the projection (the current year's
  depends on this loss); the first year uses the entered prior MAGI, else this year's wages and
  pensions. Foreign-located rentals are taxed US-only (foreign tax is not modelled).
- State and local income tax sees positive rental income as interest and dividends (the local
  profiles have no rental income type).
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.projection.models import PropertyPlan
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import Frozen, need

BUILDING_SHARE = Decimal("0.8")


class RentalLine(Frozen):
    id: str
    label: str
    gross_rent: Decimal
    vacancy: Decimal
    expenses: Decimal
    property_tax: Decimal
    depreciation: Decimal
    net_income: Decimal  # before the passive-loss rules
    cash: Decimal  # rent less vacancy and expenses (the property tax is a local cost)


class PassiveYear(Frozen):
    net_income: Decimal
    magi: Decimal
    allowance: Decimal
    allowed_loss: Decimal
    used_suspended: Decimal  # earlier suspended loss set against this year's net income
    released: Decimal  # suspended loss released by the sale of the last rented property
    taxable_income: Decimal  # signed: what goes on Schedule E
    suspended_end: Decimal


def is_rented(prop: PropertyPlan, year: int) -> bool:
    return (
        prop.rented and prop.monthly_rent > 0 and (prop.sold_year is None or year < prop.sold_year)
    )


def recovery_years(rules: TaxRules) -> Decimal:
    check_runnable(rules, [Feature.RENTAL])
    return need(
        rules.federal.rental_recovery_years,
        "federal.rental_recovery_years",
        rules.tax_year,
        "rental",
    )


def depreciation_basis(prop: PropertyPlan) -> Decimal:
    if prop.depreciable_basis is not None:
        return prop.depreciable_basis
    return cents(
        (prop.purchase_basis if prop.purchase_basis is not None else prop.value) * BUILDING_SHARE
    )


def depreciation_this_year(prop: PropertyPlan, taken: Decimal, years: Decimal) -> Decimal:
    """A full year of straight line depreciation, or what is left of the basis."""
    if not prop.depreciate:
        return ZERO
    basis = depreciation_basis(prop)
    return min(cents(basis / years), max(basis - taken, ZERO))


def rental_line(
    prop: PropertyPlan,
    *,
    rent_index: Decimal,
    expense_index: Decimal,
    property_tax: Decimal,
    depreciation: Decimal,
) -> RentalLine:
    gross = cents(prop.monthly_rent * 12 * rent_index)
    vacancy = cents(gross * prop.vacancy_pct)
    expenses = cents(prop.rental_expenses_annual * expense_index)
    cash = gross - vacancy - expenses
    return RentalLine(
        id=prop.id,
        label=prop.label,
        gross_rent=gross,
        vacancy=vacancy,
        expenses=expenses,
        property_tax=property_tax,
        depreciation=depreciation,
        net_income=cash - property_tax - depreciation,
        cash=cash,
    )


def passive_year(
    *,
    net_income: Decimal,
    suspended: Decimal,
    magi: Decimal,
    release: bool,
    status: FilingStatus,
    rules: TaxRules,
) -> PassiveYear:
    """The year's taxable rental income (signed) and the suspended balance carried on."""
    check_runnable(rules, [Feature.RENTAL])
    pl = rules.federal.passive_loss
    cap = need(pl.allowance, "federal.passive_loss.allowance", rules.tax_year, "rental").get(status)
    start = need(
        pl.phaseout_start, "federal.passive_loss.phaseout_start", rules.tax_year, "rental"
    ).get(status)
    rate = need(pl.phaseout_rate, "federal.passive_loss.phaseout_rate", rules.tax_year, "rental")
    allowance = max(cap - cents(rate * max(magi - start, ZERO)), ZERO)
    used = allowed = ZERO
    carried = suspended
    if net_income >= 0:
        used = min(suspended, net_income)
        carried -= used
        taxable = net_income - used
    else:
        loss = -net_income
        allowed = min(loss, allowance)
        carried += loss - allowed
        taxable = -allowed
    released = ZERO
    if release and carried > 0:
        released, carried = carried, ZERO
        taxable -= released
    return PassiveYear(
        net_income=net_income,
        magi=magi,
        allowance=allowance,
        allowed_loss=allowed,
        used_suspended=used,
        released=released,
        taxable_income=taxable,
        suspended_end=carried,
    )
