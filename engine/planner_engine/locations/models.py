"""Location profiles: user-editable data, not code (BRIEF 3.2c).

A profile says what changes when the household lives somewhere: whether US-resident rules (ACA,
Medicaid, state tax) apply, the local income tax by income type, a special regime, treaty
treatment of US income, asset and property taxes, health cost, living costs, the currency and an
inheritance-tax stub. US federal tax is always computed by the federal tax core; a profile only
adds local tax and costs on top (and a simplified foreign tax credit against US tax).

Every tax value is a sourced `Leaf` like the rule tables: a value with `source` and `verified`, or
`null` with a `TODO(verify)` note. A null value blocks only a run that needs it (the error names
the profile and the value path). A treatment that is a modelling choice rather than a sourced rule
carries an `assumption` note, shown in the UI and the trace.

Local tax tables are written for one `tax_year`; a later year uses the latest table not after it,
marked "projected", with money amounts inflation-indexed only where the table is `indexed` by law
(e.g. Idaho's thresholds).

A profile with `local_tax: None` adds nothing: no local tax, no costs (the step 8 profile shape,
which older saved plans have).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.rules.models import Leaf
from planner_engine.tax.common import Frozen

# Which HHS poverty-guideline table applies (`poverty_guidelines.<area>` in the rules).
FplArea = Literal["contiguous_48_and_dc", "alaska", "hawaii"]

# Income types a profile treats one by one (BRIEF 3.2c). Amounts are the year's US-dollar figures
# from the projection: wages gross, pensions, the ordinary-income part of IRA/plan distributions,
# Roth distributions (gross), Roth conversions (taxable amount), Social Security (gross),
# interest and dividends, and realized capital gains.
IncomeType = Literal[
    "wages",
    "pensions",
    "pretax_distributions",
    "roth_distributions",
    "roth_conversions",
    "social_security",
    "interest_dividends",
    "capital_gains",
]
INCOME_TYPES: tuple[IncomeType, ...] = (
    "wages",
    "pensions",
    "pretax_distributions",
    "roth_distributions",
    "roth_conversions",
    "social_security",
    "interest_dividends",
    "capital_gains",
)
INCOME_LABELS: dict[IncomeType, str] = {
    "wages": "Wages",
    "pensions": "Pensions",
    "pretax_distributions": "401(k)/IRA pre-tax distributions",
    "roth_distributions": "Roth distributions",
    "roth_conversions": "Roth conversions",
    "social_security": "Social Security",
    "interest_dividends": "Interest and dividends",
    "capital_gains": "Capital gains",
}

Money = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]
RateValue = Annotated[Decimal, Field(ge=0, le=1, allow_inf_nan=False)]


class PerHousehold(Frozen):
    """An amount for a single filer and for a couple assessed jointly."""

    single: Money
    joint: Money


class LocalBracket(Frozen):
    over: Money
    rate: RateValue


class Zone(Frozen):
    """One zone of a formula tariff (e.g. section 32a EStG): for income x from `start`,
    tax = (a * t + b) * t + c with t = (x - base) / divisor. A linear zone has a = 0."""

    start: Money
    base: Money = Decimal(0)
    divisor: Annotated[Decimal, Field(gt=0)] = Decimal(1)
    a: Decimal = Decimal(0)
    b: Decimal = Decimal(0)
    c: Decimal = Decimal(0)


class Schedule(Frozen):
    """A progressive tariff: marginal brackets or formula zones (ascending)."""

    kind: Literal["brackets", "zones"]
    brackets: tuple[LocalBracket, ...] = ()
    zones: tuple[Zone, ...] = ()

    @model_validator(mode="after")
    def _ascending(self) -> Self:
        starts = (
            [b.over for b in self.brackets]
            if self.kind == "brackets"
            else [z.start for z in self.zones]
        )
        if not starts or starts[0] != 0:
            raise ValueError("a schedule starts at 0")
        if starts != sorted(starts) or len(set(starts)) != len(starts):
            raise ValueError("schedule starts must be strictly ascending")
        return self


class TaxTable(Frozen):
    """The progressive tax of one tax year.

    `joint`: "splitting" taxes a couple at twice the tax on half the joint base (section 32a(5)
    EStG); "joint_schedule" uses `joint_schedule` for a couple (Idaho's married column);
    "individual" splits the base in half and taxes each half alone (Italy taxes each person; the
    split is a simplification when one person has most of the income).
    """

    tax_year: int
    schedule: Leaf[Schedule]
    joint: Literal["splitting", "joint_schedule", "individual"] = "splitting"
    joint_schedule: Leaf[Schedule] | None = None
    # Base rounded down to the whole currency unit, and tax rounded down (section 32a(1) EStG).
    round_down: bool = False
    # Money amounts in the schedule follow inflation in projected years (indexed by law).
    indexed: bool = False

    @model_validator(mode="after")
    def _joint(self) -> Self:
        if self.joint == "joint_schedule" and self.joint_schedule is None:
            raise ValueError("joint_schedule is needed when joint = 'joint_schedule'")
        return self


class FlatGroup(Frozen):
    """Income taxed apart from the progressive tariff at one rate (e.g. Abgeltungsteuer)."""

    label: str
    rate: Leaf[RateValue]
    allowance: Leaf[PerHousehold] | None = None  # deducted from the group's income first


class YearShare(Frozen):
    from_year: int
    share: RateValue


class IncomeTreatment(Frozen):
    """How one income type is taxed locally, and the treaty position on it.

    method: "schedule" adds `taxable_share` of the amount to the progressive base; "flat" taxes it
    in `flat_group`; "exempt" leaves it out (for a `federal_taxable_income` base it is subtracted).
    `share_by_start_year`: the taxable share fixed by the year the benefit started (German
    Besteuerungsanteil, section 22 Nr. 1 Satz 3 a aa EStG) instead of `taxable_share`.
    Treaty: `us_taxes` False means the treaty leaves this income to the residence country even for
    US citizens (it is then left out of US income); `credit` says whether local tax on it can be
    credited against US tax (the simplified foreign tax credit).
    """

    method: Literal["schedule", "flat", "exempt"]
    flat_group: str | None = None
    taxable_share: Leaf[RateValue] | None = None  # None: the whole amount
    share_by_start_year: Leaf[tuple[YearShare, ...]] | None = None
    us_taxes: bool = True
    credit: Literal["full", "none"] = "full"
    treaty_note: str | None = None
    treaty_source: str | None = None
    assumption: str | None = None  # set when this treatment is a modelling choice, not a rule

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if (self.method == "flat") != (self.flat_group is not None):
            raise ValueError("flat_group is given exactly when method is 'flat'")
        return self


class Surcharge(Frozen):
    """A tax on the income tax (Solidaritaetszuschlag) or on the progressive base (Italian
    regional and municipal surcharges).

    on_tax: `rate` x the tax of `applies_to` ("schedule" or a flat group), charged only when that
    tax exceeds `exemption`, and at most `phase_in_rate` x (tax - exemption).
    on_base: `rate` x the progressive base."""

    key: str
    label: str
    kind: Literal["on_tax", "on_base"]
    applies_to: str = "schedule"
    rate: Leaf[RateValue]
    exemption: Leaf[PerHousehold] | None = None
    phase_in_rate: Leaf[RateValue] | None = None
    note: str | None = None


class LocalTax(Frozen):
    """Local income tax.

    base: "federal_taxable_income" starts from US taxable income (Form 1040 line 15) and subtracts
    the federally taxable part of exempt income types (a US state such as Idaho);
    "local_income" adds up the income types taxed on the schedule (a foreign country).
    """

    base: Literal["federal_taxable_income", "local_income"]
    tables: tuple[TaxTable, ...]
    income: dict[IncomeType, IncomeTreatment]
    flat_groups: dict[str, FlatGroup] = Field(default_factory=dict)
    surcharges: tuple[Surcharge, ...] = ()
    # Simplified foreign tax credit against US income tax: credit = min(local tax on creditable
    # income, US income tax x creditable income / total income). No carryovers, no baskets.
    foreign_tax_credit: bool = False
    note: str | None = None

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        missing = [t for t in INCOME_TYPES if t not in self.income]
        if missing:
            raise ValueError(f"local tax treatment needed for {', '.join(missing)}")
        for t, rule in self.income.items():
            if rule.flat_group is not None and rule.flat_group not in self.flat_groups:
                raise ValueError(f"{t}: unknown flat group {rule.flat_group!r}")
        groups = {"schedule", *self.flat_groups}
        for s in self.surcharges:
            if s.applies_to not in groups:
                raise ValueError(f"surcharge {s.key}: unknown target {s.applies_to!r}")
        if not self.tables:
            raise ValueError("at least one tax table")
        years = [t.tax_year for t in self.tables]
        if years != sorted(years) or len(set(years)) != len(years):
            raise ValueError("tax tables must be in ascending, unique tax years")
        return self


class EligibilityItem(Frozen):
    """One personal condition of a special regime, ticked by the user."""

    key: str
    label: str
    ticked: bool = False
    source: str | None = None


class SpecialRegime(Frozen):
    """A flat rate on foreign-source income in place of the normal local tax, for a number of
    years from the year the household moves to the location (or `start_year`).

    It applies only when every checklist item is ticked; otherwise the normal settings apply and
    the trace says which item is missing. After `duration_years` the normal settings apply again
    (post-regime). `exempts_asset_taxes` waives the foreign-asset and foreign-property taxes."""

    name: str
    rate: Leaf[RateValue]
    covers: tuple[IncomeType, ...]  # income types taxed at the regime rate
    duration_years: Leaf[int]
    start_year: int | None = None
    checklist: tuple[EligibilityItem, ...] = ()
    exempts_asset_taxes: bool = False
    note: str | None = None


class AssetTaxes(Frozen):
    """Yearly taxes on what the household owns, while living here.

    financial_assets_rate: on the December 31 value of the accounts (foreign financial assets,
    e.g. IVAFE); foreign_property_rate: on a home in another country (e.g. IVIE);
    home_property_rate: on a home in this location (e.g. Valley County levy), after the
    homeowner's exemption (share of the value, up to the cap)."""

    financial_assets_rate: Leaf[RateValue] | None = None
    foreign_property_rate: Leaf[RateValue] | None = None
    home_property_rate: Leaf[RateValue] | None = None
    home_exemption_share: Leaf[RateValue] | None = None
    home_exemption_cap: Leaf[Money] | None = None
    note: str | None = None


class RateComponent(Frozen):
    label: str
    rate: Leaf[RateValue]


class AgePremium(Frozen):
    from_age: int
    annual: Money  # local currency, start-year amount


class LocalHealth(Frozen):
    """Health cost in years at this location (charged to the cash need).

    us_cliffs: ACA, Medicaid and Medicare/IRMAA through the existing cliff module (nothing extra;
    in a non-US-resident profile only Medicare/IRMAA remain).
    percent_of_income: the sum of `components` x each person's income of `income_types` (half of
    the household's each), capped at `income_cap` per person, at least `minimum_annual`.
    fixed_annual: `minimum_annual` per person. premium_by_age: `premiums` per person by age.
    Local-currency amounts; `minimum_annual` and premiums are start-year amounts, inflation-indexed.
    """

    kind: Literal["us_cliffs", "percent_of_income", "fixed_annual", "premium_by_age", "none"]
    components: tuple[RateComponent, ...] = ()
    income_types: tuple[IncomeType, ...] = ()
    income_cap: Leaf[Money] | None = None
    minimum_annual: Leaf[Money] | None = None
    premiums: tuple[AgePremium, ...] = ()
    note: str | None = None


class LivingCost(Frozen):
    """Spending at this location: the baseline x `multiplier`, plus `extra_annual` (local
    currency, start-year amount, indexed; e.g. rent). User assumptions, not rules."""

    multiplier: Annotated[Decimal, Field(gt=0, le=10)] = Decimal(1)
    extra_annual: Money = Decimal(0)
    note: str | None = None


class InheritanceClass(Frozen):
    relationship: str  # spouse, child, grandchild, other
    exemption: Leaf[Money]


class InheritanceBand(Frozen):
    up_to: Money | None  # None: no upper limit
    rates: dict[str, RateValue]  # by tax class label


class InheritanceTax(Frozen):
    """Stub for step 11 (inheritance): shown, not used by the projection yet."""

    exemptions: tuple[InheritanceClass, ...] = ()
    bands: Leaf[tuple[InheritanceBand, ...]] | None = None
    note: str | None = None


class LocationProfile(Frozen):
    id: Annotated[str, Field(min_length=1, max_length=80)]
    name: str = ""
    country: Annotated[str, Field(pattern=r"^[A-Z]{2}$")] = "US"
    region: str | None = None  # e.g. the US state code "ID"
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")] = "USD"
    # US-resident rules (ACA marketplace, Medicaid) apply in years at this location. Medicare and
    # IRMAA follow enrolment, not residence, so they apply either way.
    us_resident: bool = True
    fpl_area: FplArea = "contiguous_48_and_dc"
    # True: the state covers the ACA adult group (42 CFR 435.119), so adults 19-64 qualify up to
    # 133% FPL plus the 5% disregard. False: no adult-group coverage. Null: unknown, Medicaid is
    # not evaluated (nothing else is blocked).
    medicaid_expansion: Leaf[bool]
    local_tax: LocalTax | None = None
    special_regime: SpecialRegime | None = None
    asset_taxes: AssetTaxes = AssetTaxes()
    health: LocalHealth = LocalHealth(kind="us_cliffs")
    living_cost: LivingCost = LivingCost()
    inheritance: InheritanceTax | None = None
    notes: str | None = None


__all__ = [
    "INCOME_LABELS",
    "INCOME_TYPES",
    "AgePremium",
    "AssetTaxes",
    "EligibilityItem",
    "FlatGroup",
    "FplArea",
    "IncomeTreatment",
    "IncomeType",
    "InheritanceBand",
    "InheritanceClass",
    "InheritanceTax",
    "LivingCost",
    "LocalBracket",
    "LocalHealth",
    "LocalTax",
    "LocationProfile",
    "PerHousehold",
    "RateComponent",
    "Schedule",
    "SpecialRegime",
    "Surcharge",
    "TaxTable",
    "YearShare",
    "Zone",
]
