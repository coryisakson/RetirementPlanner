"""Scenario inputs and the year table for a multi-year projection of one scenario.

All money inputs are nominal dollars of `start_year` ("today's dollars" on an SSA statement or a
pay slip); amounts marked as indexed grow each later year by the inflation assumption (wages by
their own growth rate). Every output is nominal; `YearRow.deflator` turns a figure into
start-year (real) dollars.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.models import Account, EmployerPlan, OwnerId
from planner_engine.accounts.money import Cents, Rate, Share, SignedCents
from planner_engine.markets.returns import ASSET_CLASSES, AssetClass
from planner_engine.rules.models import FilingStatus
from planner_engine.step import PenaltyLine
from planner_engine.tax.common import Frozen, TraceEntry

MAX_YEARS = 100


class SocialSecurityPlan(Frozen):
    """Either a PIA (monthly, at full retirement age, from the SSA statement) and a claim age, or
    the monthly benefit already being received."""

    pia_monthly: Cents | None = None
    claim_age_years: Annotated[int, Field(ge=62, le=70)] = 67
    claim_age_months: Annotated[int, Field(ge=0, le=11)] = 0
    current_monthly_benefit: Cents | None = None

    @model_validator(mode="after")
    def _one_basis(self) -> Self:
        if (self.pia_monthly is None) == (self.current_monthly_benefit is None):
            raise ValueError("give pia_monthly (with a claim age) or current_monthly_benefit")
        if (self.claim_age_years, self.claim_age_months) > (70, 0):
            raise ValueError("claim age is at most 70 (no delayed credits after 70)")
        return self


class PensionPlan(Frozen):
    annual: Cents  # start-year dollars if indexed, else the nominal amount from start
    start_year: int
    indexed: bool = False  # cost-of-living adjusted with the inflation assumption


class PersonPlan(Frozen):
    birth_date: date
    # The first day not working. None: not working at all if `wages` is 0, else works throughout.
    retirement_date: date | None = None
    wages: Cents = Decimal(0)  # annual gross pay in start-year dollars, before plan deferrals
    wage_growth: Rate | None = None  # annual; None = the inflation assumption
    life_expectancy: Annotated[int, Field(ge=50, le=120)] = 95
    social_security: SocialSecurityPlan | None = None
    pension: PensionPlan | None = None


class ContributionPlan(Frozen):
    """Yearly contributions to one account in start-year dollars (limits from the rules apply).

    With `while_working` they stop when the owner retires and are cut pro rata in the retirement
    year. Amounts are indexed by inflation when `indexed`.
    """

    employee_deferral: Cents = Decimal(0)
    employer: Cents = Decimal(0)
    after_tax: Cents = Decimal(0)
    amount: Cents = Decimal(0)  # IRA, HSA, brokerage or cash deposit
    hsa_coverage: Literal["self_only", "family"] = "self_only"
    indexed: bool = True
    while_working: bool = True
    end_year: int | None = None  # last year of contributions


class AccountPlan(Frozen):
    account: Account  # balances at December 31 of the year before `start_year`
    # Asset-class weights (summing to 1). Default: cash accounts all cash; others need a mix.
    asset_mix: dict[AssetClass, Share] | None = None
    contributions: ContributionPlan | None = None
    # Employer plan of the owner's current job: the separation year is set to the retirement year
    # (rule of 55, still-working RMD exception).
    current_employer: bool = False

    @model_validator(mode="after")
    def _mix(self) -> Self:
        if self.asset_mix is not None:
            if sum(self.asset_mix.values(), Decimal(0)) != 1:
                raise ValueError(f"{self.account.id}: asset mix must sum to 1")
        elif self.account.kind != "cash":
            raise ValueError(f"{self.account.id}: asset_mix is required")
        if self.current_employer and not isinstance(self.account, EmployerPlan):
            raise ValueError(f"{self.account.id}: current_employer applies to employer plans")
        return self

    @property
    def mix(self) -> dict[AssetClass, Decimal]:
        return dict(self.asset_mix) if self.asset_mix is not None else {"cash": Decimal(1)}


class OneOffSpending(Frozen):
    year: int
    amount: Cents  # nominal dollars of that year
    label: str = ""


class SpendingPlan(Frozen):
    annual: Cents  # start-year dollars
    indexed: bool = True
    one_off: tuple[OneOffSpending, ...] = ()


DEFAULT_RETURNS: dict[AssetClass, Decimal] = {
    "stocks": Decimal("0.06"),
    "bonds": Decimal("0.035"),
    "cash": Decimal("0.02"),
    "real_estate": Decimal("0.04"),
}


class Assumptions(Frozen):
    inflation: Annotated[Decimal, Field(ge=-0.5, le=0.5)] = Decimal("0.025")
    # Fixed annual total return per asset class (the `FixedReturnPath`).
    returns: dict[AssetClass, Annotated[Decimal, Field(ge=-1, le=1)]] = Field(
        default_factory=lambda: dict(DEFAULT_RETURNS)
    )

    @model_validator(mode="after")
    def _all_classes(self) -> Self:
        missing = [c for c in ASSET_CLASSES if c not in self.returns]
        if missing:
            raise ValueError(f"returns needed for {', '.join(missing)}")
        return self


class Scenario(Frozen):
    name: str = ""
    start_year: int
    end_year: int | None = None  # default: the year the last person reaches life expectancy
    filing_status: FilingStatus
    taxpayer: PersonPlan
    spouse: PersonPlan | None = None
    accounts: tuple[AccountPlan, ...]
    spending: SpendingPlan
    assumptions: Assumptions = Assumptions()

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        joint = self.filing_status is FilingStatus.MFJ
        if joint and self.spouse is None:
            raise ValueError("married filing jointly needs the spouse")
        if self.spouse is not None and not joint:
            raise ValueError("only married filing jointly is projected for a couple so far")
        ids = [a.account.id for a in self.accounts]
        if len(set(ids)) != len(ids):
            raise ValueError("account ids must be unique")
        people = self.people
        for a in self.accounts:
            if a.account.owner not in people:
                raise ValueError(f"{a.account.id}: owner {a.account.owner} is not in the household")
        if self.horizon_end < self.start_year:
            raise ValueError("end_year is before start_year")
        if self.horizon_end - self.start_year + 1 > MAX_YEARS:
            raise ValueError(f"at most {MAX_YEARS} years")
        return self

    @property
    def people(self) -> dict[OwnerId, PersonPlan]:
        out: dict[OwnerId, PersonPlan] = {"taxpayer": self.taxpayer}
        if self.spouse is not None:
            out["spouse"] = self.spouse
        return out

    @property
    def horizon_end(self) -> int:
        if self.end_year is not None:
            return self.end_year
        return max(p.birth_date.year + p.life_expectancy for p in self.people.values())


# --- results -------------------------------------------------------------------------------------


class IncomeLines(Frozen):
    wages: Cents  # gross pay
    taxable_wages: Cents  # W-2 box 1 (after pre-tax deferrals)
    social_security: Cents
    taxable_social_security: Decimal
    pension: Cents
    interest: Cents
    ordinary_dividends: Cents
    qualified_dividends: Cents
    capital_gains: SignedCents
    taxable_distributions: SignedCents  # ordinary income from IRA and plan withdrawals


class WithdrawalLine(Frozen):
    account_id: str
    purpose: str  # rmd, qcd, sepp, medical, strategy, spending
    treatment: str  # ordinary, qualified_roth, nonqualified_roth, basis, capital_gain, ...
    amount: SignedCents
    taxable: SignedCents


class YearRow(Frozen):
    year: int
    ages: dict[str, int]  # age on the birthday in the year
    rules_status: Literal["verified", "projected"]
    rules_projected_from: int | None
    deflator: Decimal  # nominal / deflator = start-year dollars
    working: dict[str, bool]
    income: IncomeLines
    withdrawals: tuple[WithdrawalLine, ...]
    withdrawals_total: Cents
    withdrawals_by_treatment: dict[str, SignedCents]
    rmd_required: Cents
    rmds: dict[str, Cents]  # per account
    contributions: Cents  # accepted into accounts, employer money included
    contributions_from_household: Cents
    spending: Cents
    agi: Decimal
    taxable_income: Decimal
    income_tax: Decimal
    niit: Decimal
    additional_tax: Decimal  # Form 5329 / SEPP recapture
    federal_tax: Decimal
    effective_rate: Decimal  # federal tax / total income (Form 1040 line 9)
    marginal_rate: Decimal  # ordinary bracket of the top dollar
    marginal_preferential_rate: Decimal | None
    penalties: tuple[PenaltyLine, ...]
    growth: SignedCents
    surplus: Cents  # cash left after spending and tax
    surplus_deposited: Cents  # to cash or taxable at year end (else it leaves the plan)
    shortfall: Cents
    shortfall_flag: bool
    start_balances: dict[str, SignedCents]
    end_balances: dict[str, SignedCents]
    end_total: SignedCents
    trace: list[TraceEntry]


class ProjectionSummary(Frozen):
    years: int
    lifetime_federal_tax: Decimal
    lifetime_additional_tax: Decimal
    shortfall_years: tuple[int, ...]
    first_rmd_year: int | None
    social_security_start: dict[str, int | None]
    ending_balance: SignedCents
    ending_balance_real: Decimal


class ProjectionResult(Frozen):
    scenario_name: str
    start_year: int
    end_year: int
    return_path: str
    inflation: Decimal
    rows: tuple[YearRow, ...]
    summary: ProjectionSummary
