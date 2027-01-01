"""Account types and their tax sub-balances.

Every account is an immutable snapshot of balances at a point in time (the one-year step takes the
December 31 balances of the prior year and returns the December 31 balances of its year). Money is
`Decimal` dollars to the cent. Earnings sub-balances are signed: after a loss the account can be
worth less than its basis, but no balance is ever negative.

Sub-balances by tax source (CLAUDE.md, BRIEF 3.2a):
- taxable brokerage: market value and cost basis (average cost; every sale is long-term)
- traditional IRA: pre-tax balance (nondeductible IRA basis / Form 8606 is not modelled)
- Roth IRA: regular contribution basis, conversion layers (each with its own 5-year clock, taxable
  and nontaxable parts) and earnings
- 401(k)/403(b)/457(b): pre-tax, designated Roth (contributions + earnings, own 5-year clock) and
  after-tax (basis + earnings)
- alternative holdings (metals, crypto, art and collectibles): market value and cost basis (average
  cost), a tax class and the preset's assumptions
- HSA and cash: one balance
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import ZERO, Cents, Share, SignedCents
from planner_engine.tax.common import Frozen

OwnerId = Literal["taxpayer", "spouse"]
PlanType = Literal["401k", "403b", "457b"]
# Sub-balances of an employer plan a withdrawal can name.
PlanSource = Literal["pre_tax", "after_tax", "roth"]


class _Account(Frozen):
    id: Annotated[str, Field(min_length=1)]
    owner: OwnerId = "taxpayer"
    name: str = ""


class CashAccount(_Account):
    """Checking, savings or money market; growth is taxable interest."""

    kind: Literal["cash"] = "cash"
    balance: Cents = ZERO

    @property
    def total(self) -> Cents:
        return self.balance


class TaxableAccount(_Account):
    """Taxable brokerage. `dividend_yield` of the balance is paid each year as dividends (taxed,
    reinvested, adding to basis); `realized_gain_yield` is realized as long-term capital gain each
    year (Schedule D line 15), reinvested and added to basis; the rest of the total return is
    unrealized appreciation."""

    kind: Literal["taxable"] = "taxable"
    balance: Cents = ZERO
    cost_basis: Cents = ZERO
    dividend_yield: Share = ZERO
    qualified_dividend_share: Share = Decimal(1)
    realized_gain_yield: Share = ZERO

    @property
    def total(self) -> Cents:
        return self.balance


# The projection's own taxable account for reinvested Social Security ("claim at 62 and reinvest").
# Withdrawal policies draw it only after every other account (`is_ss_reinvest`).
SS_REINVEST_ID = "ss-reinvest"
SS_REINVEST_NAME = "Social Security reinvestment"


def is_ss_reinvest(account: _Account) -> bool:
    return account.id == SS_REINVEST_ID


class InheritedFrom(Frozen):
    """A surviving spouse keeps the account as a beneficiary (inherited IRA) rather than as their
    own: distributions are penalty-free (death, IRC 72(t)(2)(A)(ii)) and RMDs start the year the
    deceased spouse would have reached the applicable age (Treas. Reg. 1.401(a)(9)-3(d)), over the
    survivor's single life expectancy recalculated each year."""

    birth_date: date  # the deceased owner's
    death_year: int


class TraditionalIra(_Account):
    kind: Literal["traditional_ira"] = "traditional_ira"
    balance: Cents = ZERO
    inherited_from: InheritedFrom | None = None

    @property
    def total(self) -> Cents:
        return self.balance


class ConversionLayer(Frozen):
    """One year's conversions (or plan rollovers) into a Roth IRA, recovered first-in first-out.

    `taxable` was included in income when converted (it carries the 10% additional tax if
    distributed within its 5-year period before an exception applies); `nontaxable` was basis.
    """

    year: int
    taxable: Cents = ZERO
    nontaxable: Cents = ZERO

    @property
    def total(self) -> Cents:
        return self.taxable + self.nontaxable


class RothIra(_Account):
    """Roth IRA with the Pub. 590-B ordering sub-balances.

    `first_contribution_year` is the first tax year for which any contribution (regular or
    conversion) was made to a Roth IRA of this owner; it starts the qualified-distribution clock.
    The ordering rules aggregate all of an owner's Roth IRAs; this engine applies them per
    account, which is exact when each owner has one Roth IRA.
    """

    kind: Literal["roth_ira"] = "roth_ira"
    contributions: Cents = ZERO
    conversions: tuple[ConversionLayer, ...] = ()
    earnings: SignedCents = ZERO
    first_contribution_year: int | None = None

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.total < 0:
            raise ValueError(f"{self.id}: Roth IRA balance cannot be negative")
        years = [c.year for c in self.conversions]
        if years != sorted(years) or len(set(years)) != len(years):
            raise ValueError(f"{self.id}: one conversion layer per year, oldest first")
        if (self.contributions or self.conversions) and self.first_contribution_year is None:
            raise ValueError(f"{self.id}: first_contribution_year is needed with contributions")
        return self

    @property
    def conversion_total(self) -> Cents:
        return sum((c.total for c in self.conversions), ZERO)

    @property
    def total(self) -> Cents:
        return self.contributions + self.conversion_total + self.earnings


class PlanFeatures(Frozen):
    """Checkboxes set when the plan account is created (BRIEF 3.2a)."""

    allows_after_tax: bool = False
    allows_in_plan_roth_conversion: bool = False
    allows_roth_employer_contributions: bool = False


class EmployerPlan(_Account):
    """401(k), 403(b) or 457(b) with pre-tax, designated Roth and after-tax sub-balances.

    `separation_year` is the calendar year the owner left the employer that maintains this plan
    (None while still working there). It drives the rule of 55 and the still-working RMD
    exception, both of which apply to this plan only.
    """

    kind: Literal["employer_plan"] = "employer_plan"
    plan_type: PlanType = "401k"
    employer: str = ""
    pre_tax: Cents = ZERO
    # Employer-match part of `pre_tax` (a component, not an extra balance): entry convenience.
    employer_match: Cents = ZERO
    roth_contributions: Cents = ZERO
    roth_earnings: SignedCents = ZERO
    roth_first_contribution_year: int | None = None
    after_tax_basis: Cents = ZERO
    after_tax_earnings: SignedCents = ZERO
    features: PlanFeatures = PlanFeatures()
    # Share of employee elective deferrals designated Roth (e.g. 0.4 = 40% Roth, 60% pre-tax).
    roth_percentage: Share = ZERO
    roth_employer_contributions: bool = False  # only if the plan allows it
    # The plan pays every distribution pro rata from all sub-balances (no source selection).
    forces_pro_rata: bool = False
    separation_year: int | None = None
    # 72(t)(10): qualified public safety employee in a governmental plan (or private firefighter).
    public_safety_employee: bool = False
    years_of_service_at_separation: int | None = None
    # RMD still-working exception: plan allows delaying RMDs until retirement, owner not a 5% owner.
    still_working_rmd_exception: bool = True
    five_percent_owner: bool = False
    inherited_from: InheritedFrom | None = None  # spouse beneficiary, not treated as own

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.roth_total < 0 or self.after_tax_total < 0:
            raise ValueError(f"{self.id}: a plan sub-balance cannot be negative")
        if self.employer_match > self.pre_tax:
            raise ValueError(f"{self.id}: employer match cannot exceed the pre-tax balance")
        if (
            self.roth_employer_contributions
            and not self.features.allows_roth_employer_contributions
        ):
            raise ValueError(f"{self.id}: plan does not allow Roth employer contributions")
        if (self.after_tax_basis or self.after_tax_earnings) and not self.features.allows_after_tax:
            raise ValueError(
                f"{self.id}: after-tax money in a plan without after-tax contributions"
            )
        if self.roth_contributions and self.roth_first_contribution_year is None:
            raise ValueError(f"{self.id}: roth_first_contribution_year is needed with Roth money")
        return self

    @property
    def roth_total(self) -> SignedCents:
        return self.roth_contributions + self.roth_earnings

    @property
    def after_tax_total(self) -> SignedCents:
        return self.after_tax_basis + self.after_tax_earnings

    @property
    def rmd_base(self) -> SignedCents:
        """Sub-balances subject to lifetime RMDs: designated Roth is exempt from 2024 (SECURE 2.0
        sec. 325; Pub. 575 "you aren't required to take distributions from the designated Roth
        account at any age")."""
        return self.pre_tax + self.after_tax_total

    def source_balance(self, source: PlanSource) -> SignedCents:
        if source == "pre_tax":
            return self.pre_tax
        if source == "after_tax":
            return self.after_tax_total
        return self.roth_total

    @property
    def total(self) -> SignedCents:
        return self.pre_tax + self.roth_total + self.after_tax_total


class Hsa(_Account):
    """Health savings account; drawn only for qualified medical expenses (tax-free)."""

    kind: Literal["hsa"] = "hsa"
    balance: Cents = ZERO

    @property
    def total(self) -> Cents:
        return self.balance


class AlternativeAccount(_Account):
    """Alternative holdings: precious metals (physical or a metals ETF), crypto held directly, art
    and collectibles. A taxable account that pays no dividends or interest.

    `preset` picks the defaults (`alternatives.ALT_PRESETS`); any field left out is filled from it
    and any field given is kept. The value grows each year at inflation + `real_return` -
    `holding_cost` (assumptions, not forecasts); `volatility` is the annual standard deviation used
    only where a run draws random returns. A sale brings in the value less `sale_cost`; the gain is
    those net proceeds less the average-cost basis, taxed by `tax_class` (`collectible`: ordinary
    rates capped at 28%; `property`: the normal 0/15/20% rates). Basis above value is a loss."""

    kind: Literal["alternative"] = "alternative"
    preset: Literal["gold", "silver", "other_metals", "crypto", "art_collectibles", "other"]
    form: Literal["physical", "etf"] | None = None  # metals only
    balance: Cents = ZERO
    cost_basis: Cents = ZERO
    real_return: Annotated[Decimal, Field(ge=-0.5, le=0.5, allow_inf_nan=False)]
    holding_cost: Share
    sale_cost: Share
    tax_class: Literal["collectible", "property"]
    volatility: Share

    @model_validator(mode="before")
    @classmethod
    def _fill_from_preset(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        from planner_engine.accounts.alternatives import ALT_PRESETS

        spec = ALT_PRESETS.get(data.get("preset", ""))
        if spec is None:  # the field validator reports the unknown preset
            return data
        out = dict(data)
        if out.get("form") is None:
            # `physical` for metals (they can also be `etf`), None for presets without a form
            out["form"] = "physical" if spec.forms else None
        elif out["form"] not in spec.forms:
            raise ValueError(f"{data.get('id')}: {spec.label} has no {out['form']!r} form")
        for k, v in spec.defaults(out["form"]).items():
            if out.get(k) is None:
                out[k] = v
        return out

    @property
    def total(self) -> Cents:
        return self.balance


Account = Annotated[
    CashAccount
    | TaxableAccount
    | AlternativeAccount
    | TraditionalIra
    | RothIra
    | EmployerPlan
    | Hsa,
    Field(discriminator="kind"),
]

RETIREMENT_KINDS = frozenset({"traditional_ira", "roth_ira", "employer_plan"})
