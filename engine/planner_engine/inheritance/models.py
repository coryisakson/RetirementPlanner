"""Estate inputs (heirs, death years, beneficiary designations) and the inheritance result.

All money is nominal dollars. Heir income is in start-year dollars and indexed by inflation.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import Cents, Share
from planner_engine.locations.models import Relationship
from planner_engine.rules.models import FilingStatus
from planner_engine.tax.common import Frozen, TraceEntry

SPOUSE = "spouse"  # beneficiary id of the surviving spouse in a designation

HeirPolicy = Literal["even", "back_loaded", "tax_minimizing"]
SpouseElection = Literal["treat_as_own", "inherited_ira"]
HeirStatus = Literal["single", "mfj", "hoh"]


class Heir(Frozen):
    """A non-spouse heir. `income` is their other taxable income (wages, start-year dollars,
    indexed) for the heir tax model; `filing_status` theirs. `eligible` marks an eligible
    designated beneficiary the birth date cannot show (disabled or chronically ill)."""

    id: Annotated[str, Field(min_length=1, max_length=40, pattern=r"^[a-z0-9][a-z0-9_-]*$")]
    name: str = ""
    relationship: Relationship = "child"
    birth_date: date
    income: Cents = Decimal(0)
    filing_status: HeirStatus = "single"
    disabled_or_chronically_ill: bool = False

    @model_validator(mode="after")
    def _not_spouse(self) -> Self:
        if self.id == SPOUSE or self.relationship == "spouse":
            raise ValueError("the spouse is not an heir entry; designate 'spouse' instead")
        return self

    @property
    def label(self) -> str:
        return self.name or self.id

    @property
    def status(self) -> FilingStatus:
        return FilingStatus(self.filing_status)


class BeneficiaryShare(Frozen):
    beneficiary: str  # "spouse" or an heir id
    share: Annotated[Decimal, Field(gt=0, le=1)]


class Designation(Frozen):
    """Beneficiaries of one account. `primary` shares sum to 1; empty means the default (the
    surviving spouse, else the heirs equally). `contingent` takes a share whose primary
    beneficiary died first (empty: the heirs equally)."""

    account_id: str
    primary: tuple[BeneficiaryShare, ...] = ()
    contingent: tuple[BeneficiaryShare, ...] = ()

    @model_validator(mode="after")
    def _shares(self) -> Self:
        for label, part in (("primary", self.primary), ("contingent", self.contingent)):
            if part and sum((s.share for s in part), Decimal(0)) != 1:
                raise ValueError(f"{self.account_id}: {label} shares must sum to 1")
            ids = [s.beneficiary for s in part]
            if len(set(ids)) != len(ids):
                raise ValueError(f"{self.account_id}: a beneficiary is listed twice")
        if any(s.beneficiary == SPOUSE for s in self.contingent):
            raise ValueError(f"{self.account_id}: the spouse cannot be a contingent beneficiary")
        return self


class EstatePlan(Frozen):
    """Step 11 estate inputs. Death years themselves are on each `PersonPlan`."""

    heirs: tuple[Heir, ...] = ()
    designations: tuple[Designation, ...] = ()
    # How each heir draws an inherited pre-tax account within the payout rule.
    heir_policy: HeirPolicy = "tax_minimizing"
    # The surviving spouse's choice for inherited IRAs and plans.
    spouse_election: SpouseElection = "treat_as_own"
    # Survivor years: the survivor keeps a home for a dependent child (qualifying surviving
    # spouse status for the years after the death, IRC 2(a)).
    survivor_dependent_child: bool = False
    # Survivor years: spending as a share of the couple's (1 = unchanged).
    survivor_spending_share: Annotated[Decimal, Field(gt=0, le=2)] = Decimal(1)
    # Pension continued to the survivor as a share of the decedent's (0 = single-life pension).
    pension_survivor_share: Share = Decimal(0)
    # The executor elects portability of the first decedent's unused exclusion (IRC 2010(c)(4)).
    portability: bool = True
    # Taxable gifts made during life (IRC 2001(b)(1)(B)), start-year dollars, per person.
    adjusted_taxable_gifts: Cents = Decimal(0)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        ids = [h.id for h in self.heirs]
        if len(set(ids)) != len(ids):
            raise ValueError("heir ids must be unique")
        known = set(ids) | {SPOUSE}
        for d in self.designations:
            for s in (*d.primary, *d.contingent):
                if s.beneficiary not in known:
                    raise ValueError(f"{d.account_id}: no heir {s.beneficiary!r}")
        accounts = [d.account_id for d in self.designations]
        if len(set(accounts)) != len(accounts):
            raise ValueError("one designation per account")
        return self

    def designation(self, account_id: str) -> Designation | None:
        return next((d for d in self.designations if d.account_id == account_id), None)


# --- results -------------------------------------------------------------------------------------

PayoutRule = Literal[
    "ten_year",
    "ten_year_annual_rmd",
    "life_expectancy",
    "minor_then_ten_year",
    "income_now",
    "none",
]


class ScheduleYear(Frozen):
    year: int
    heir_age: int
    start_balance: Decimal
    required: Decimal  # the annual RMD for the year (0 when none is required)
    distribution: Decimal
    taxable: Decimal
    heir_tax: Decimal  # extra federal tax on the heir's return from this distribution
    after_tax: Decimal
    marginal_rate: Decimal
    divisor: Decimal | None = None


class InheritedAccount(Frozen):
    """One heir's share of one account and how it reaches them."""

    account_id: str
    account_name: str
    kind: str  # pretax, roth, taxable, cash, hsa
    heir_id: str
    share: Decimal
    value: Decimal  # at death (December 31 of the death year)
    rule: PayoutRule
    rule_text: str
    policy: str  # the schedule chosen (even, back-loaded, fill to a bracket, ...)
    growth_rate: Decimal  # the account's return, also the discount rate
    income_tax: Decimal  # heir's federal income tax, death-year dollars (discounted)
    income_tax_nominal: Decimal
    after_tax: Decimal  # value - income tax (death-year dollars)
    basis_step_up: Decimal = Decimal(0)  # taxable accounts: unrealized gain wiped out (1014)
    schedule: tuple[ScheduleYear, ...] = ()
    candidates: dict[str, Decimal] = Field(default_factory=dict)  # policy -> discounted tax


class HeirResult(Frozen):
    heir_id: str
    name: str
    relationship: str
    received: Decimal  # gross value of what passes to the heir
    debts: Decimal  # the heir's share of the debts (mortgage) paid from the estate
    estate_tax: Decimal  # the heir's share of the federal estate tax
    inheritance_tax: Decimal  # local (location) inheritance tax
    income_tax: Decimal  # inherited IRA/plan/HSA income tax (death-year dollars)
    net: Decimal  # received - debts - all three taxes
    accounts: tuple[InheritedAccount, ...]


class EstateTaxResult(Frozen):
    gross_estate: Decimal
    debts: Decimal
    marital_deduction: Decimal
    taxable_estate: Decimal
    adjusted_taxable_gifts: Decimal
    tentative_tax: Decimal
    basic_exclusion: Decimal
    dsue: Decimal  # deceased spousal unused exclusion carried in (portability)
    applicable_exclusion: Decimal
    credit: Decimal
    tax: Decimal
    unused_exclusion: Decimal  # DSUE available to a surviving spouse
    trace: TraceEntry


class LocalInheritanceLine(Frozen):
    heir_id: str
    relationship: str
    tax_class: str | None
    received_local: Decimal
    exemption_local: Decimal
    taxable_local: Decimal
    rate: Decimal | None
    tax_local: Decimal
    tax: Decimal  # USD


class DeathEvent(Frozen):
    """One death and what passes: to the surviving spouse (first death) or to the heirs."""

    year: int
    decedents: tuple[str, ...]  # owner keys
    survivor: str | None  # the surviving spouse's owner key, if any
    location_id: str | None
    location_name: str
    gross_estate: Decimal
    debts: Decimal
    to_spouse: Decimal
    to_heirs: Decimal
    estate_taxes: dict[str, EstateTaxResult]  # per decedent
    estate_tax: Decimal  # all decedents
    inheritance_tax: Decimal  # local, all recipients (USD)
    inheritance_tax_to_spouse: Decimal
    local_lines: tuple[LocalInheritanceLine, ...]
    heirs: tuple[HeirResult, ...]
    blocked: tuple[str, ...] = ()  # null values that stopped part of the computation
    notes: tuple[str, ...] = ()
    trace: list[TraceEntry] = Field(default_factory=list)


class InheritanceResult(Frozen):
    """After-tax value to heirs: estate value -> estate tax -> local inheritance tax -> heirs'
    income tax -> net, per heir. Conservation: gross estate = net to heirs + all taxes + debts
    + what the surviving spouse kept (first death only)."""

    events: tuple[DeathEvent, ...]
    gross_estate: Decimal  # the final estate (and first-death transfers to heirs)
    debts: Decimal
    estate_tax: Decimal
    inheritance_tax: Decimal
    heirs_income_tax: Decimal
    tax_on_heirs: Decimal  # all three layers
    net_to_heirs: Decimal
    net_to_heirs_real: Decimal  # start-year dollars (deflated from the final death year)
    by_heir: dict[str, Decimal]  # heir id -> net
    policy: HeirPolicy
    method: str
    blocked: tuple[str, ...] = ()
    notes: tuple[str, ...] = ()


__all__ = [
    "SPOUSE",
    "BeneficiaryShare",
    "DeathEvent",
    "Designation",
    "EstatePlan",
    "EstateTaxResult",
    "Heir",
    "HeirPolicy",
    "HeirResult",
    "InheritanceResult",
    "InheritedAccount",
    "LocalInheritanceLine",
    "PayoutRule",
    "ScheduleYear",
    "SpouseElection",
]
