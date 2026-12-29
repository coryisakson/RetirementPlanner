"""Scenario inputs and the year table for a multi-year projection of one scenario.

All money inputs are nominal dollars of `start_year` ("today's dollars" on an SSA statement or a
pay slip); amounts marked as indexed grow each later year by the inflation assumption (wages by
their own growth rate). Every output is nominal; `YearRow.deflator` turns a figure into
start-year (real) dollars.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal, Self

from pydantic import (
    Field,
    PrivateAttr,
    SerializerFunctionWrapHandler,
    model_serializer,
    model_validator,
)

from planner_engine.accounts.models import (
    Account,
    EmployerPlan,
    OwnerId,
)
from planner_engine.accounts.money import Cents, Rate, Share, SignedCents, cents
from planner_engine.cliffs.year import CliffYear
from planner_engine.inheritance.models import EstatePlan, InheritanceResult
from planner_engine.locations.models import LocationProfile
from planner_engine.locations.tax import LocalYearResult
from planner_engine.markets.allocation import AllocationPlan
from planner_engine.markets.models import MarketSettings
from planner_engine.markets.returns import ASSET_CLASSES, AssetClass
from planner_engine.rules.models import FilingStatus
from planner_engine.step import FeieYear, PenaltyLine
from planner_engine.strategies.ceilings import Ceiling
from planner_engine.strategies.models import StrategyPlan
from planner_engine.strategies.mortgage import MortgagePlan, MortgageYear
from planner_engine.tax.common import Frozen, TraceEntry
from planner_engine.withdrawals.models import SpendingStrategy

MAX_YEARS = 100
SS_OFF = "Social Security is switched off"  # reason shown where claiming-age options skip
SS_EARLY_LOCKED = "claim age is locked to 62 by the early-claim setting"  # same, early-claim on
MAX_YEAR = 9999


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
    name: str = ""  # for labels ("Alex 401(k) - Employer"); not used by the math
    birth_date: date
    # The first day not working. None: not working at all if `wages` is 0, else works throughout.
    retirement_date: date | None = None
    wages: Cents = Decimal(0)  # annual gross pay in start-year dollars, before plan deferrals
    wage_growth: Rate | None = None  # annual; None = the inflation assumption
    life_expectancy: Annotated[int, Field(ge=50, le=120)] = 95
    social_security: SocialSecurityPlan | None = None
    pension: PensionPlan | None = None
    # Step 11: the year this person dies (modelled at the end of the year). None: lives to the
    # end of the projection (life expectancy), as before.
    death_year: int | None = None


class ExtraContribution(Frozen):
    """A contribution on top of the account's usual ones for a run of years: `start_year` to
    `end_year`, both included (for example 100 more a year of after-tax money for 2027 to 2028).

    The amounts are what is added each year, in the same fields as the usual contribution. Unlike
    the usual amounts they are not indexed unless `indexed` is set (then they are start-year
    dollars, like the usual ones). The account's `while_working` rule applies to them too (cut pro
    rata in the retirement year, none after it), and the same yearly limits apply to the total.
    """

    start_year: int
    end_year: int
    employee_deferral: Cents = Decimal(0)
    employer: Cents = Decimal(0)
    after_tax: Cents = Decimal(0)
    amount: Cents = Decimal(0)
    indexed: bool = False

    @model_validator(mode="after")
    def _years(self) -> Self:
        if self.end_year < self.start_year:
            raise ValueError("extra contribution: end_year is before start_year")
        if not (self.employee_deferral or self.employer or self.after_tax or self.amount):
            raise ValueError("extra contribution: give an amount")
        return self


class ContributionPlan(Frozen):
    """Yearly contributions to one account in start-year dollars (limits from the rules apply).

    With `while_working` they stop when the owner retires and are cut pro rata in the retirement
    year. Amounts are indexed by inflation when `indexed`. `extra` adds dated amounts on top.
    """

    employee_deferral: Cents = Decimal(0)
    employer: Cents = Decimal(0)
    after_tax: Cents = Decimal(0)
    amount: Cents = Decimal(0)  # IRA, HSA, brokerage or cash deposit
    hsa_coverage: Literal["self_only", "family"] = "self_only"
    indexed: bool = True
    while_working: bool = True
    end_year: int | None = None  # last year of contributions
    # HSA only: the most this HSA pays toward the household's medical expenses per year while its
    # owner works (start-year dollars, indexed with the spending index like `medical_annual`).
    # None: the HSA pays all medical expenses, as before. The rest is paid from income, so the HSA
    # stays invested. Cut pro rata in the retirement year; no cap after retirement.
    hsa_medical_while_working: Cents | None = None
    extra: tuple[ExtraContribution, ...] = ()


class AccountPlan(Frozen):
    account: Account  # balances at December 31 of the year before `start_year`
    # Asset-class weights (summing to 1). Default: cash accounts all cash; others need a mix.
    asset_mix: dict[AssetClass, Share] | None = None
    contributions: ContributionPlan | None = None
    # Employer plan of the owner's current job: the separation year is set to the retirement year
    # (rule of 55, still-working RMD exception).
    current_employer: bool = False
    # A fixed nominal return a year for this account in every year and on every return path,
    # instead of the asset mix times the market's returns (the mix is still kept, for the
    # allocation and for removing the override). Alternative holdings have their own assumption.
    return_override: Annotated[Decimal, Field(ge=-0.5, le=0.5, allow_inf_nan=False)] | None = None

    @model_validator(mode="after")
    def _mix(self) -> Self:
        if self.account.kind == "alternative":
            if self.asset_mix is not None:
                raise ValueError(
                    f"{self.account.id}: an alternative holding earns its own assumption return, "
                    "not an asset mix"
                )
            if self.contributions is not None:
                raise ValueError(f"{self.account.id}: alternative holdings take no contributions")
        elif self.asset_mix is not None:
            if sum(self.asset_mix.values(), Decimal(0)) != 1:
                raise ValueError(f"{self.account.id}: asset mix must sum to 1")
        elif self.account.kind != "cash":
            raise ValueError(f"{self.account.id}: asset_mix is required")
        if self.return_override is not None and self.account.kind == "alternative":
            raise ValueError(
                f"{self.account.id}: an alternative holding earns its own assumption return"
            )
        if self.current_employer and not isinstance(self.account, EmployerPlan):
            raise ValueError(f"{self.account.id}: current_employer applies to employer plans")
        return self

    @property
    def mix(self) -> dict[AssetClass, Decimal]:
        return dict(self.asset_mix) if self.asset_mix is not None else {"cash": Decimal(1)}


class OneOffSpending(Frozen):
    year: int
    amount: Cents  # nominal dollars of that year, or start-year dollars when `todays_dollars`
    label: str = ""
    # Off for items saved before the flag existed (their amount is nominal, so results keep).
    todays_dollars: bool = False

    @model_serializer(mode="wrap")
    def _omit_nominal_flag(self, handler: SerializerFunctionWrapHandler) -> Any:
        # Saved items keep their exact stored shape (no new key) until the flag is on.
        out = handler(self)
        if isinstance(out, dict) and not out.get("todays_dollars"):
            out.pop("todays_dollars", None)
        return out


class SpendingPlan(Frozen):
    annual: Cents  # start-year dollars
    indexed: bool = True
    one_off: tuple[OneOffSpending, ...] = ()
    # Household qualified medical expenses on top of `annual`, start-year dollars, indexed with
    # `indexed`. HSAs pay them first, tax-free; the rest comes from regular funding.
    medical_annual: Cents = Decimal(0)
    # Step 12: the spending strategy from its start year (default: `annual`, indexed, as before).
    strategy: SpendingStrategy = SpendingStrategy()


DEFAULT_RETURNS: dict[AssetClass, Decimal] = {
    "stocks": Decimal("0.06"),
    "bonds": Decimal("0.035"),
    "cash": Decimal("0.02"),
    "real_estate": Decimal("0.04"),
}


class Assumptions(Frozen):
    inflation: Annotated[Decimal, Field(ge=-0.5, le=0.5)] = Decimal("0.025")
    # Separate yearly inflation for entered health costs; None indexes them with the general
    # `inflation` assumption exactly as before.
    health_inflation: Annotated[Decimal, Field(ge=-0.5, le=0.5)] | None = None
    # Fixed annual total return per asset class (the `FixedReturnPath`).
    returns: dict[AssetClass, Annotated[Decimal, Field(ge=-1, le=1)]] = Field(
        default_factory=lambda: dict(DEFAULT_RETURNS)
    )
    # US dollars per unit of each local currency (the `FixedFxPath`), e.g. {"EUR": "1.0957"}.
    fx: dict[Annotated[str, Field(pattern=r"^[A-Z]{3}$")], Annotated[Decimal, Field(gt=0)]] = Field(
        default_factory=dict
    )

    @model_validator(mode="after")
    def _all_classes(self) -> Self:
        missing = [c for c in ASSET_CLASSES if c not in self.returns]
        if missing:
            raise ValueError(f"returns needed for {', '.join(missing)}")
        return self


CoverageKind = Literal["employer", "aca", "medicare", "other"]


class CoveragePeriod(Frozen):
    """One person's health coverage for a range of years (inclusive).

    Years no period covers default to employer coverage while working, Medicare from the year the
    person turns 65 (from the month of the 65th birthday, the month before when born on the 1st),
    and "other" otherwise. An ACA period switches to Medicare at 65 on its own; an employer or
    other period after 65 means Medicare (and IRMAA) is deferred.
    """

    person: OwnerId
    kind: CoverageKind
    start_year: int
    end_year: int | None = None  # None: to the end of the projection
    # ACA: this person's full-year benchmark (second-lowest-cost silver) premium and the premium
    # of the plan bought (default: the benchmark), start-year dollars when `indexed`.
    slcsp_annual: Cents | None = None
    premium_annual: Cents | None = None
    indexed: bool = True
    part_d: bool = True  # Medicare: enrolled in Part D (pays the Part D IRMAA too)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.end_year is not None and self.end_year < self.start_year:
            raise ValueError("coverage end_year is before start_year")
        if self.kind == "aca" and self.slcsp_annual is None:
            raise ValueError("ACA coverage needs the benchmark (SLCSP) premium")
        if self.kind != "aca" and (self.slcsp_annual or self.premium_annual):
            raise ValueError("premiums are entered for ACA coverage only")
        return self

    def covers(self, year: int) -> bool:
        return self.start_year <= year and (self.end_year is None or year <= self.end_year)


HealthPhase = Literal["working", "before_65", "age_65_plus"]
HEALTH_PHASES: tuple[HealthPhase, ...] = ("working", "before_65", "age_65_plus")


class PhaseHealthCosts(Frozen):
    """One person's yearly health costs in one phase, start-year (today's) dollars, indexed with
    `assumptions.health_inflation` (general inflation when that is unset). None: not entered
    (counts as 0 and is shown as "not entered")."""

    # Working: the employee share of an employer plan. Retired before 65: premiums for coverage
    # the planner does not compute (a retiree or COBRA plan, dental). 65 and over: Medigap, a
    # Part D plan or other extras on top of the computed Part B and IRMAA. An ACA plan is entered
    # as a coverage period instead (its premium less the credit is computed).
    premium_annual: Cents | None = None
    out_of_pocket_annual: Cents | None = None  # deductibles, copays, prescriptions, dental, vision


class PersonHealthCosts(Frozen):
    person: OwnerId
    working: PhaseHealthCosts = PhaseHealthCosts()
    before_65: PhaseHealthCosts = PhaseHealthCosts()
    age_65_plus: PhaseHealthCosts = PhaseHealthCosts()

    def phase(self, name: HealthPhase) -> PhaseHealthCosts:
        return getattr(self, name)  # type: ignore[no-any-return]


class HealthPlan(Frozen):
    coverage: tuple[CoveragePeriod, ...] = ()
    # Schema 26: premiums and out-of-pocket by phase and person. `spending.medical_annual` stays
    # the household's out-of-pocket fallback for years where nobody has an entry.
    costs: tuple[PersonHealthCosts, ...] = ()
    household_size: Annotated[int, Field(ge=1, le=20)] | None = None  # default: the people
    # IRMAA MAGI (AGI + tax-exempt interest + excluded foreign income) of tax years before
    # `start_year`, for the lookback of the first two premium years.
    prior_magi: dict[int, Cents] = Field(default_factory=dict)
    # A year whose MAGI is within this many dollars below a threshold is flagged "near".
    near_cliff_margin: Cents = Decimal(5000)

    @model_validator(mode="after")
    def _one_costs_entry_per_person(self) -> Self:
        people = [c.person for c in self.costs]
        if len(set(people)) != len(people):
            raise ValueError("health costs: one entry per person")
        return self

    @model_validator(mode="after")
    def _no_overlap(self) -> Self:
        for a in self.coverage:
            for b in self.coverage:
                if a is b or a.person != b.person:
                    continue
                a_end = a.end_year if a.end_year is not None else MAX_YEAR
                b_end = b.end_year if b.end_year is not None else MAX_YEAR
                if a.start_year <= b_end and b.start_year <= a_end:
                    raise ValueError(f"coverage periods for {a.person} overlap")
        return self


class LawScenario(Frozen):
    """User overrides of rule values for "what if the law changes" runs."""

    # None: the rules' `aca.subsidy_cliff`; False: no 400% FPL limit (as in 2021-2025).
    aca_subsidy_cliff: bool | None = None
    # True: in years on a marketplace plan, medical spending (`spending.medical_annual`) is the
    # patient's share for the year's CSR tier (rules `aca.cost_sharing_patient_share`). None or
    # False: the full amount, as before.
    aca_cost_sharing: bool | None = None


FeieTest = Literal["auto", "bona_fide_residence", "physical_presence"]


class FeieClaim(Frozen):
    """One person's foreign earned income exclusion (Form 2555) for the years of a timeline
    segment abroad. Off by default: an unchecked claim changes nothing.

    The qualifying period runs from `arrival_date` (default: January 1 of the first year of the
    unbroken run of segments at this location) to `departure_date` (default: December 31 of the
    run's last year). "auto" picks the bona fide residence test when the period includes a whole
    calendar year (Pub. 54 ch. 4: once met, it also covers the part years at either end), else
    the physical presence test. `physical_presence_full_days` defaults to the full days between
    arrival and departure (at most 365): the person is taken to be abroad every day of the stay.

    Housing (Form 2555 Part VI) is figured with this person's `housing_expenses`, in the
    location's currency a year, start-year amount, indexed by inflation and prorated to the
    qualifying days; the limit is the profile's `feie_housing_location` row of the IRS notice,
    or the general limit. A couple sharing a home enters the expenses on one person (the joint
    method: one base amount).

    IRC 911(e): the election applies to that year and all later years until revoked; after a
    revocation it cannot be made again for the next five tax years without IRS consent. A later
    segment abroad with the box unchecked is treated as a revocation and flagged.
    """

    claim_feie: bool = False
    test: FeieTest = "auto"
    claim_housing_exclusion: bool = False
    arrival_date: date | None = None
    departure_date: date | None = None
    physical_presence_full_days: Annotated[int, Field(ge=0, le=366)] | None = None
    housing_expenses: Cents = Decimal(0)

    @model_validator(mode="after")
    def _dates(self) -> Self:
        if (
            self.arrival_date is not None
            and self.departure_date is not None
            and self.departure_date < self.arrival_date
        ):
            raise ValueError("FEIE: departure date is before the arrival date")
        return self


class LocationSegment(Frozen):
    """From `start_year` on, the household lives at the profile `location_id` (until the next
    segment starts)."""

    location_id: str
    start_year: int
    # Form 2555 election per person for this segment's years (schema 10; empty: not claimed).
    feie: dict[OwnerId, FeieClaim] = Field(default_factory=dict)
    # SOFA status (schema 11): no German local health premiums or local income tax for these
    # years, and so no foreign tax credit. The user's declaration; the engine applies it as set.
    sofa_exemption: bool = False


SellingCostPct = Annotated[Decimal, Field(ge=0, le=Decimal("0.2"))]


class HomePlan(Frozen):
    """The household's home, for property taxes: the local property tax while living at its
    location, a foreign-property tax (e.g. IVIE) while living abroad."""

    value: Cents  # market value at the start, start-year dollars
    location_id: str  # profile of the place the home is in
    growth: Annotated[Decimal, Field(ge=-0.5, le=0.5)] | None = None  # None: inflation
    sold_year: int | None = None  # sold this year: no property taxes from then on, see below
    # Assessed / market value: counties tax the assessed value. The exemption (Idaho homeowner
    # exemption and cap) is taken on the assessed value. The estate always uses market value.
    assessed_ratio: Annotated[Decimal, Field(gt=0, le=Decimal("1.5"))] = Decimal(1)
    # Schema 19, the sale in `sold_year`: price = the indexed value, less selling costs, less the
    # cost basis (start-year dollars, NOT indexed; None: the start `value`, no gain at the start)
    # = the gain. A loss is not taxed and not carried over. The net proceeds after tax go to the
    # account `sale_proceeds_to` (None: the proceeds are SPENT in the sale year; only a taxable or
    # cash account can be chosen), `sale_reinvest_pct` of them (default all) when it is set.
    purchase_basis: Cents | None = None
    selling_cost_pct: SellingCostPct = Decimal("0.06")
    sale_proceeds_to: str | None = None
    sale_reinvest_pct: Annotated[Decimal, Field(ge=0, le=1)] = Decimal(1)
    # IRC 121: the exclusion ($250,000 single, $500,000 joint) applies when this is the primary
    # residence. The 2-of-5-year ownership and use test is not modelled.
    primary_residence: bool = True


class PropertyPlan(Frozen):
    """A property the household owns besides (or instead of) the `home`, taxed at its OWN
    location's property-tax rate every year it is owned, wherever the household lives. No
    homeowner exemption (it is not the primary residence). A rented property with no
    `monthly_rent` is not taxed here (as before); with rent, property tax is charged and the
    rental income is taxed (schema 19)."""

    id: str
    label: str
    location_id: str  # profile of the place the property is in
    value: Cents  # market value at the start, start-year dollars
    growth: Annotated[Decimal, Field(ge=-0.5, le=0.5)] | None = None  # None: inflation
    sold_year: int | None = None  # sold this year: no property tax from then on, see below
    rented: bool = False
    # Assessed / market value: the tax base is value x ratio (no exemption). The estate always
    # uses market value.
    assessed_ratio: Annotated[Decimal, Field(gt=0, le=Decimal("1.5"))] = Decimal(1)
    # Schema 19, the sale (as on the home; IRC 121 never applies, IRC 1031 is not modelled).
    purchase_basis: Cents | None = None
    selling_cost_pct: SellingCostPct = Decimal("0.06")
    sale_proceeds_to: str | None = None
    sale_reinvest_pct: Annotated[Decimal, Field(ge=0, le=1)] = Decimal(1)
    # Schema 19, rental while `rented` and not sold. Amounts are start-year dollars: rent grows
    # with `rent_growth` (None: inflation), expenses with inflation. Property tax is added
    # automatically. 0 rent keeps the old behaviour (no income, no property tax).
    monthly_rent: Cents = Decimal(0)
    rent_growth: Annotated[Decimal, Field(ge=-0.5, le=0.5)] | None = None
    vacancy_pct: Annotated[Decimal, Field(ge=0, le=1)] = Decimal("0.05")
    rental_expenses_annual: Cents = Decimal(0)
    depreciate: bool = True
    depreciable_basis: Cents | None = None  # None: 80% of the purchase basis (or value)


class ComparisonWeights(Frozen):
    """Weights of the overall winner in a scenario comparison (step 10), saved with the version.

    Each metric is scaled across the scenarios compared, 0 for the best and 1 for the worst; the
    overall score is the weighted sum and the lowest wins. 0 leaves a metric out."""

    tax: Annotated[Decimal, Field(ge=0, le=10)] = Decimal(1)  # lifetime federal + local tax
    cliff_costs: Annotated[Decimal, Field(ge=0, le=10)] = Decimal(1)  # lost subsidy + IRMAA
    after_tax_value: Annotated[Decimal, Field(ge=0, le=10)] = Decimal(1)  # real, to heirs
    ending_net_worth: Annotated[Decimal, Field(ge=0, le=10)] = Decimal(0)  # real
    shortfall_years: Annotated[Decimal, Field(ge=0, le=10)] = Decimal(1)
    # Step 11: net to heirs after estate, inheritance and heirs' income tax (real).
    net_to_heirs: Annotated[Decimal, Field(ge=0, le=10)] = Decimal(0)


Weight = Annotated[Decimal, Field(ge=0, le=10)]


class RecommendationWeights(Frozen):
    """What matters in the recommendations (step 12b), saved with the version. Each metric is
    put on a common scale before weighting (`planner_engine.recommend.score`), so a weight of 2
    counts twice as much as a weight of 1 whatever the metric's unit."""

    spending: Weight = Decimal(1)  # lifetime after-tax spending (real, mean over paths)
    success: Weight = Decimal(1)  # share of paths with no shortfall year
    stability: Weight = Decimal(1)  # 1 - the average path's deepest real spending cut
    heirs: Weight = Decimal(1)  # value to heirs (real, median path)
    worst_case: Weight = Decimal(1)  # 10th-percentile ending balance (real)

    @model_validator(mode="after")
    def _some(self) -> Self:
        if not any(getattr(self, k) for k in type(self).model_fields):
            raise ValueError("give at least one recommendation weight above 0")
        return self


WEIGHT_PRESETS: dict[str, RecommendationWeights] = {
    "balanced": RecommendationWeights(),
    "max_spending": RecommendationWeights(
        spending=Decimal(3),
        success=Decimal(1),
        stability=Decimal("0.5"),
        heirs=Decimal(0),
        worst_case=Decimal("0.5"),
    ),
    "safety_first": RecommendationWeights(
        spending=Decimal("0.5"),
        success=Decimal(3),
        stability=Decimal(1),
        heirs=Decimal(0),
        worst_case=Decimal(2),
    ),
    "heirs": RecommendationWeights(
        spending=Decimal("0.5"),
        success=Decimal(1),
        stability=Decimal(0),
        heirs=Decimal(3),
        worst_case=Decimal(1),
    ),
}


class RecommendationSettings(Frozen):
    """Recommendation run settings saved with the version (schema 9)."""

    weights: RecommendationWeights = RecommendationWeights()
    preset: str | None = "balanced"  # the preset the weights came from (None: edited)
    # Hard constraint: candidates with a lower success rate are not recommended while another
    # candidate meets it.
    min_success_rate: Share | None = None
    paths: Annotated[int, Field(ge=1, le=2000)] = 100  # shared return paths per candidate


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
    health: HealthPlan = HealthPlan()
    location: LocationProfile | None = None  # None: US resident, Medicaid not evaluated
    law: LawScenario = LawScenario()
    strategy: StrategyPlan = StrategyPlan()  # default: baseline order, nothing else
    # Step 9b. The plan's own copies of location profiles (versioned with the plan) and the
    # timeline of where the household lives. Years before the first segment (or every year, with
    # no timeline) use `location` as before.
    locations: tuple[LocationProfile, ...] = ()
    location_timeline: tuple[LocationSegment, ...] = ()
    mortgage: MortgagePlan | None = None
    home: HomePlan | None = None
    # Schema 13: further owned properties, each taxed at its own location's rate.
    properties: tuple[PropertyPlan, ...] = ()
    # Schema 14: a US state whose income tax keeps running while the household lives elsewhere
    # (None: no domicile tax). Must be a profile in the plan with `us_resident` true.
    domicile_state_id: str | None = None
    # Schema 15: no Social Security of any kind is paid (own, spousal, survivor). The entered PIAs
    # and claim ages stay saved; the projection ignores them while this is true.
    never_claim_social_security: bool = False
    # Schema 16: claim at 62 (the saved claim ages stay) and invest the benefit, net of the tax it
    # causes and of the earnings test, in the taxable brokerage account instead of spending it.
    # Exclusive with `never_claim_social_security`.
    ss_claim_early_reinvest: bool = False
    # Schema 17: asset mix of the ring-fenced account that holds the reinvested benefit (None:
    # the mix of the plan's first taxable account). Only read while `ss_claim_early_reinvest`.
    ss_reinvest_asset_mix: dict[AssetClass, Share] | None = None
    # Schema 22: "Reinvest surplus": the surplus of a non-working year (income and withdrawals
    # above spending and tax) is deposited in `reinvest_surplus_to` (a taxable or cash account)
    # instead of being spent. Off by default: the surplus is spent and reported. Working years
    # invest only through account contributions.
    reinvest_surplus: bool = False
    reinvest_surplus_to: str | None = None
    # Step 10: weights for the scenario comparison's overall winner.
    comparison: ComparisonWeights = ComparisonWeights()
    # Step 11: heirs, beneficiary designations and survivor settings.
    estate: EstatePlan = EstatePlan()
    # Step 12: the market model for Monte Carlo, replay and stress runs (default: fixed).
    market: MarketSettings = MarketSettings()
    # Step 12b: a household stock share, glide path and asset location (None: each account's
    # own mix, as before), and the recommendation weights and settings.
    allocation: AllocationPlan | None = None
    recommendation: RecommendationSettings = RecommendationSettings()
    # Set by `with_tax_home`: `location_timeline[0]` is the added plan-location entry, a run of
    # its own (never merged with a next entry at the same place). Not saved.
    _tax_home_entry: bool = PrivateAttr(default=False)

    @model_validator(mode="after")
    def _hsa_medical_while_working(self) -> Self:
        total = Decimal(0)
        for i, plan in enumerate(self.accounts):
            c = plan.contributions
            cap = c.hsa_medical_while_working if c is not None else None
            if cap is None:
                continue
            path = f"accounts[{i}].contributions.hsa_medical_while_working"
            if plan.account.kind != "hsa":
                raise ValueError(f"{path}: only an HSA account can pay medical expenses")
            total += cap
        # The engine charges the per-person entries when anyone has one, else the household figure
        # (never both), so the cap is measured against the same one. Only people in the plan count.
        working = [
            c.working.out_of_pocket_annual
            for c in self.health.costs
            if c.person in self.people and c.working.out_of_pocket_annual is not None
        ]
        medical = sum(working, Decimal(0)) if working else self.spending.medical_annual
        if total > medical:
            raise ValueError(
                "spending.medical_annual / accounts[].contributions.hsa_medical_while_working: "
                "HSA medical spending while working cannot exceed the household's medical "
                f"expenses ({medical}); the HSA entries add up to {total}"
            )
        return self

    @model_validator(mode="after")
    def _reinvest_mix(self) -> Self:
        if self.ss_reinvest_asset_mix is not None and (
            sum(self.ss_reinvest_asset_mix.values(), Decimal(0)) != 1
        ):
            raise ValueError("ss_reinvest_asset_mix: weights must sum to 1")
        return self

    @model_validator(mode="after")
    def _social_security_switches(self) -> Self:
        if self.ss_claim_early_reinvest and self.never_claim_social_security:
            raise ValueError(
                "ss_claim_early_reinvest and never_claim_social_security cannot both be on: "
                "claiming at 62 and reinvesting needs a benefit to claim"
            )
        return self

    @model_validator(mode="after")
    def _locations(self) -> Self:
        ids = [p.id for p in self.locations]
        if len(set(ids)) != len(ids):
            raise ValueError("location profile ids must be unique")
        starts = [s.start_year for s in self.location_timeline]
        # Each entry runs until the next one starts (the last has no end), so two entries
        # overlap exactly when they start in the same year.
        twice = sorted({y for y in starts if starts.count(y) > 1})
        if twice:
            raise ValueError(
                f"location timeline: two entries start in {twice[0]}. Entries cannot overlap: "
                "change one start year or remove one"
            )
        if starts != sorted(starts):
            raise ValueError("location timeline entries must be in order of their start years")
        known = set(ids)
        for s in self.location_timeline:
            if s.location_id not in known:
                raise ValueError(f"timeline: no location profile {s.location_id!r} in the plan")
        if self.home is not None and self.home.location_id not in known | (
            {self.location.id} if self.location else set()
        ):
            raise ValueError(f"home: no location profile {self.home.location_id!r} in the plan")
        prop_ids = [x.id for x in self.properties]
        if len(set(prop_ids)) != len(prop_ids):
            raise ValueError("property ids must be unique")
        for x in self.properties:
            if x.location_id not in known | ({self.location.id} if self.location else set()):
                raise ValueError(
                    f"properties[{x.id}]: no location profile {x.location_id!r} in the plan"
                )
        sales = [(self.home.sold_year, self.home.sale_proceeds_to, "home")] if self.home else []
        sales += [(x.sold_year, x.sale_proceeds_to, f"properties[{x.id}]") for x in self.properties]
        sinks = {a.account.id for a in self.accounts if a.account.kind in ("taxable", "cash")}
        for sold_year, dest, where in sales:
            if sold_year is None:
                continue
            if dest is not None and dest not in sinks:
                raise ValueError(
                    f"{where}: sale_proceeds_to {dest!r} is not a taxable or cash account in "
                    "the plan"
                )
        if self.reinvest_surplus and self.reinvest_surplus_to is None:
            raise ValueError("reinvest_surplus is on: choose reinvest_surplus_to")
        if self.reinvest_surplus_to is not None and self.reinvest_surplus_to not in sinks:
            raise ValueError(
                f"reinvest_surplus_to {self.reinvest_surplus_to!r} is not a taxable or cash "
                "account in the plan"
            )
        if self.domicile_state_id is not None:
            known_profiles = {p.id: p for p in self.locations}
            if self.location is not None:
                known_profiles.setdefault(self.location.id, self.location)
            dom = known_profiles.get(self.domicile_state_id)
            if dom is None:
                raise ValueError(
                    f"domicile_state_id: no location profile {self.domicile_state_id!r} in the plan"
                )
            if not dom.us_resident:
                raise ValueError(
                    f"domicile_state_id: {dom.id!r} must be a US-resident profile "
                    "(us_resident true)"
                )
        m = self.mortgage
        if (
            m is not None
            and m.payoff_account_id is not None
            and m.payoff_account_id not in {a.account.id for a in self.accounts}
        ):
            raise ValueError(f"mortgage payoff from unknown account {m.payoff_account_id!r}")
        all_ids = known | ({self.location.id} if self.location else set())
        for loc in self.strategy.withdrawal_by_location:
            if loc not in all_ids:
                raise ValueError(f"withdrawal policy for unknown location {loc!r}")
        by_id = {p.id: p for p in self.locations}
        people = {"taxpayer"} | ({"spouse"} if self.spouse is not None else set())
        for s in self.location_timeline:
            for owner, claim in s.feie.items():
                if owner not in people:
                    raise ValueError(f"timeline {s.start_year}: FEIE for {owner}, not in the plan")
                if not claim.claim_feie:
                    continue
                if by_id[s.location_id].us_resident:
                    raise ValueError(
                        f"timeline {s.start_year}: the foreign earned income exclusion needs a "
                        "location abroad (a tax home in a foreign country)"
                    )
                if claim.arrival_date is not None and claim.arrival_date.year < s.start_year:
                    raise ValueError(
                        f"timeline {s.start_year}: FEIE arrival date is before the segment starts"
                    )
        return self

    def segment_index(self, year: int) -> int | None:
        """Index of the timeline segment in force in `year` (None: before the first)."""
        return next(
            (
                i
                for i in range(len(self.location_timeline) - 1, -1, -1)
                if self.location_timeline[i].start_year <= year
            ),
            None,
        )

    def segment_run(self, year: int) -> tuple[int, int] | None:
        """(first, last) segment index of the unbroken run at the location in force in `year`."""
        i = self.segment_index(year)
        if i is None:
            return None
        tl = self.location_timeline
        first = last = i
        while (
            first > 0 and self._joined(first - 1) and tl[first - 1].location_id == tl[i].location_id
        ):
            first -= 1
        while (
            last + 1 < len(tl)
            and self._joined(last)
            and tl[last + 1].location_id == tl[i].location_id
        ):
            last += 1
        return first, last

    def _joined(self, i: int) -> bool:
        """Whether timeline entry `i` can join entry `i + 1` in one run at the same place: not
        the plan-location entry `with_tax_home` added before the first saved entry."""
        return not (i == 0 and self._tax_home_entry)

    def in_tax_home_entry(self, year: int) -> bool:
        """`year` is in the plan-location entry `with_tax_home` added before the first saved
        entry (the years before it)."""
        return self._tax_home_entry and self.segment_index(year) == 0

    @property
    def has_feie_claims(self) -> bool:
        return any(c.claim_feie for s in self.location_timeline for c in s.feie.values())

    def without_feie(self) -> Scenario:
        """The scenario with every FEIE box unchecked (the "without FEIE" comparison)."""
        timeline = tuple(
            s.model_copy(
                update={
                    "feie": {
                        o: c.model_copy(update={"claim_feie": False}) for o, c in s.feie.items()
                    }
                }
            )
            for s in self.location_timeline
        )
        return self.model_copy(update={"location_timeline": timeline})

    def with_tax_home(self) -> Scenario:
        """The scenario as projected: a plan with a `location` is at it from `start_year` until
        the first timeline entry starts. With no timeline that is one entry with no end, so its
        local income tax and home property tax run like any other entry's. The plan's own copy
        of the profile (`locations`, same id) is used when it has one, as for the home and the
        properties. Without a `location`, or with a timeline from `start_year`, it is unchanged.
        """
        loc = self.location
        tl = self.location_timeline
        if loc is None or (tl and tl[0].start_year <= self.start_year):
            return self
        first = LocationSegment(location_id=loc.id, start_year=self.start_year)
        profiles = self.locations
        if all(p.id != loc.id for p in profiles):
            profiles = (*profiles, loc)
        s = self.model_copy(update={"location_timeline": (first, *tl), "locations": profiles})
        s._tax_home_entry = True  # a run of its own: see `_joined`
        return s

    def location_for(self, year: int) -> LocationProfile | None:
        """The profile in force in `year`."""
        seg = next((s for s in reversed(self.location_timeline) if s.start_year <= year), None)
        if seg is None:
            return self.location
        return next(p for p in self.locations if p.id == seg.location_id)

    def segment_start(self, year: int) -> int | None:
        """First year of the unbroken run of years at the profile in force in `year`."""
        seg_i = next(
            (
                i
                for i in range(len(self.location_timeline) - 1, -1, -1)
                if self.location_timeline[i].start_year <= year
            ),
            None,
        )
        if seg_i is None:
            return None
        pid = self.location_timeline[seg_i].location_id
        start = self.location_timeline[seg_i].start_year
        while (
            seg_i > 0
            and self._joined(seg_i - 1)
            and self.location_timeline[seg_i - 1].location_id == pid
        ):
            seg_i -= 1
            start = self.location_timeline[seg_i].start_year
        return start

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
        for c in self.health.coverage:
            if c.person not in people:
                raise ValueError(f"coverage for {c.person}, who is not in the household")
        for hc in self.health.costs:
            if hc.person not in people:
                raise ValueError(f"health costs for {hc.person}, who is not in the household")
        if any(y >= self.start_year for y in self.health.prior_magi):
            raise ValueError("prior_magi is for tax years before start_year")
        for o, p in people.items():
            if p.death_year is not None and not (
                max(self.start_year, p.birth_date.year) <= p.death_year <= MAX_YEAR
            ):
                raise ValueError(f"{o}: death year must be from {self.start_year} on")
        for d in self.estate.designations:
            if d.account_id not in ids:
                raise ValueError(f"beneficiary designation for unknown account {d.account_id!r}")
            if self.spouse is None and any(s.beneficiary == "spouse" for s in d.primary):
                raise ValueError(f"{d.account_id}: no spouse to designate")
        return self

    @property
    def people(self) -> dict[OwnerId, PersonPlan]:
        out: dict[OwnerId, PersonPlan] = {"taxpayer": self.taxpayer}
        if self.spouse is not None:
            out["spouse"] = self.spouse
        return out

    @property
    def deaths(self) -> dict[OwnerId, int]:
        """Death years entered (step 11)."""
        return {o: p.death_year for o, p in self.people.items() if p.death_year is not None}

    @property
    def horizon_end(self) -> int:
        """The end year, else the last death: a death year entered, or life expectancy. With
        every death entered, the projection stops at the last one even if `end_year` is later."""
        last = max(
            p.death_year if p.death_year is not None else p.birth_date.year + p.life_expectancy
            for p in self.people.values()
        )
        if self.end_year is None:
            return last
        if len(self.deaths) == len(self.people):
            return min(self.end_year, last)
        return self.end_year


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
    # Schedule E net rental income after the passive-loss rules (signed) and the depreciation
    # taken on a rental sold this year (taxed as ordinary income here). `capital_gains` already
    # holds the taxable gain on a property sale.
    rental_income: SignedCents = Decimal(0)
    depreciation_recapture: Cents = Decimal(0)


class WithdrawalLine(Frozen):
    account_id: str
    purpose: str  # rmd, qcd, sepp, medical, strategy, spending
    treatment: str  # ordinary, qualified_roth, nonqualified_roth, basis, capital_gain, ...
    amount: SignedCents
    taxable: SignedCents


class ThresholdLine(Frozen):
    """A bracket edge or cliff line for the "income vs brackets and cliffs" chart."""

    key: str
    label: str
    basis: Literal["taxable_income", "magi"]
    amount: Decimal


class NearbyThreshold(Frozen):
    """One threshold the household's income is measured against in the income waterfall."""

    key: str  # deduction, bracket_10_top, ltcg_0_top, ss_base, ss_adjusted_base, irmaa, aca, ...
    label: str
    measure: str  # what is compared: "AGI", "taxable income", "provisional income", "IRMAA MAGI"
    value: Decimal  # the household's figure
    threshold: Decimal
    distance: Decimal  # threshold - value (negative: already over)
    rule: str


class IncomeWaterfall(Frozen):
    """Why the year is taxed: RMD + taxable SS + other income - deductions = taxable income.

    `tax_free_zone` is the standard deduction (with the 65+ additions) plus the senior deduction:
    income up to it is taxed at 0%. `zone_left` is how much more ordinary income fits before
    taxable income starts. Whole dollars, as on the return."""

    rmd: Decimal  # taxable RMD
    taxable_social_security: Decimal
    social_security: Decimal  # gross benefits (line 6a)
    conversions: Decimal
    other_ordinary: Decimal  # wages, pensions, interest, ordinary dividends, other distributions
    preferential: Decimal  # qualified dividends + net capital gain (0%/15%/20% rates)
    total_income: Decimal  # line 9
    adjustments: Decimal
    agi: Decimal
    standard_deduction: Decimal  # line 12 (itemized when larger)
    senior_deduction: Decimal  # line 13b
    tax_free_zone: Decimal
    zone_left: Decimal
    taxable_income: Decimal  # line 15
    income_tax: Decimal
    rmd_alone_over_zone: Decimal  # RMD - zone, when positive
    explanation: str
    thresholds: tuple[NearbyThreshold, ...]
    nearest: str | None  # key of the closest threshold not yet crossed


class AlternativeYear(Frozen):
    """Alternative holdings (metals, crypto, art and collectibles) in a year: only on plans that
    have any. Sales bring in `sale_proceeds` net of `sale_cost` (the cost to sell); the gain is
    those proceeds less basis, by tax class; `tax_attributable` is the federal tax with the gains
    less the tax without them (collectibles capped at 28%, crypto at the 0/15/20% rates, NIIT)."""

    balance_start: SignedCents
    balance_end: SignedCents
    sale_proceeds: Cents = Decimal(0)
    sale_cost: Cents = Decimal(0)
    gain_collectible: SignedCents = Decimal(0)
    gain_property: SignedCents = Decimal(0)
    tax_attributable: Cents = Decimal(0)


class HealthPremiums(Frozen):
    """The year's health premiums by kind (nominal dollars). ACA, Part B and IRMAA are computed
    (and charged with the tax); employer and extra are the premiums entered for the phase."""

    aca_gross: Decimal = Decimal(0)
    aca_credit: Decimal = Decimal(0)
    aca_net: Decimal = Decimal(0)
    medicare_part_b: Decimal = Decimal(0)
    irmaa: Decimal = Decimal(0)
    employer: Decimal = Decimal(0)  # employee share while working on employer coverage
    extra: Decimal = Decimal(0)  # entered: retired before 65, Medigap/Part D plan at 65+
    computed: Decimal = Decimal(
        0
    )  # aca_net + part B + IRMAA: charged with the tax, not in spending
    total: Decimal = Decimal(0)  # computed + employer + extra


class BudgetYear(Frozen):
    """The year's total budget from the row's own numbers. `total` = `spending_lines` (all the
    lines above income taxes) + `income_taxes`, and equals the row's planned spending + computed
    premiums + local costs + income taxes."""

    living: Decimal  # spending strategy / indexed spending, with the location's living-cost change
    one_off: Decimal
    inheritance_tax: Decimal  # the survivor's inheritance tax on the first death
    health_premiums: Decimal  # all kinds
    out_of_pocket: Decimal
    housing: Decimal  # mortgage payments, payoff, escrow (property tax)
    local_costs: Decimal  # asset taxes and statutory/private health abroad
    spending_lines: Decimal
    income_taxes: Decimal  # federal + local income tax - foreign tax credit
    total: Decimal
    # Splits of the lines above (major-costs S9, D1), so a client need not read `asset_taxes`
    # keys. property_tax + wealth_tax + health_abroad = local_costs; escrow (with its
    # escrow_property_tax part) is inside housing. None: a result stored before they existed.
    property_tax: Decimal | None = None  # home, other properties, foreign home (IVIE)
    wealth_tax: Decimal | None = None  # tax on financial assets (IVAFE)
    health_abroad: Decimal | None = None  # a location's statutory or private health cost
    escrow: Decimal | None = None  # escrow charged with the mortgage (tax + insurance)
    escrow_property_tax: Decimal | None = None  # the escrow's property-tax part


BUCKET_KEYS = ("living", "health_care", "housing", "taxes", "other")


def cost_buckets(b: BudgetYear) -> dict[str, Decimal] | None:
    """The five cost buckets of the major-costs review §6.1 (Living, Health care, Housing,
    Taxes, Other); they add up to `total`. Property tax goes to Housing and wealth tax to Taxes.
    None for a budget without the S9 splits."""
    if b.property_tax is None or b.wealth_tax is None or b.health_abroad is None:
        return None
    return {
        "living": b.living,
        "health_care": b.health_premiums + b.out_of_pocket + b.health_abroad,
        "housing": b.housing + b.property_tax,
        "taxes": b.income_taxes + b.wealth_tax,
        "other": b.one_off + b.inheritance_tax,
    }


def sum_budgets(years: Sequence[tuple[BudgetYear, Decimal]], real: bool) -> BudgetYear | None:
    """Each BudgetYear line summed over the years (budget, deflator). `real` turns each year's
    line into start-year dollars first, rounded to the cent per line and year. A line missing
    in any year is None. None when there are no years."""
    if not years:
        return None
    out: dict[str, Decimal | None] = {}
    for name in BudgetYear.model_fields:
        total: Decimal | None = Decimal(0)
        for b, deflator in years:
            v = getattr(b, name)
            if v is None or total is None:
                total = None
                continue
            total += cents(v / deflator) if real else v
        out[name] = total
    return BudgetYear.model_validate(out)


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
    spending: Cents  # planned spending (the budget); the leftover spent while working is extra
    total_spending: Cents = Decimal(0)  # planned spending plus leftover and surplus spent
    leftover_spent: Cents = Decimal(0)  # working year: income left after tax, spent not invested
    surplus_spent: Cents = Decimal(0)  # non-working year: surplus not reinvested, spent
    sale_proceeds_spent: Cents = Decimal(0)  # sale proceeds not reinvested (spent this year)
    reinvested: Cents = Decimal(0)  # deposited because of an explicit reinvest option
    reinvested_by_source: dict[str, Cents] = Field(default_factory=dict)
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
    surplus: Cents  # cash left after (total) spending and tax: only the part reinvested
    surplus_deposited: Cents  # reinvested surplus only (explicit setting), else 0
    shortfall: Cents
    shortfall_flag: bool
    start_balances: dict[str, SignedCents]
    end_balances: dict[str, SignedCents]
    end_total: SignedCents
    cliffs: CliffYear
    thresholds: tuple[ThresholdLine, ...]
    conversions: Cents  # Roth conversions (ordinary income, no cash)
    conversion_ceiling: Ceiling | None
    harvested_gains: Cents  # 0% gains harvest (basis raised, no cash)
    qcds: Cents
    pretax_room: Cents | None  # bracket fill: pre-tax room under the ceiling
    rmd_base: Cents  # prior Dec 31 balances the RMDs are computed from
    waterfall: IncomeWaterfall
    # Step 9b: location in force, local tax and costs, mortgage. Zero / None with no timeline.
    location_id: str | None = None
    location_name: str = ""
    currency: str = "USD"
    usd_per_unit: Decimal = Decimal(1)
    regime: str | None = None
    local_tax: Decimal = Decimal(0)  # USD: local income tax (state or foreign)
    local_tax_local: Decimal = Decimal(0)  # in the location's currency
    foreign_tax_credit: Decimal = Decimal(0)  # against US income tax (simplified)
    us_tax: Decimal = Decimal(0)  # federal tax - foreign tax credit
    asset_tax: Decimal = Decimal(0)
    # Costs left out because an input is blank (e.g. no Grundsteuermessbetrag): flagged, not zero.
    unknown_costs: list[str] = Field(default_factory=list)
    local_health_cost: Decimal = Decimal(0)  # statutory/private health abroad (USD)
    local: LocalYearResult | None = None
    mortgage: MortgageYear | None = None
    housing_cost: Decimal = Decimal(0)  # mortgage payments + payoff + escrow in spending
    itemized_deductions: Decimal | None = None  # Schedule A total offered (None: no facts)
    deduction_kind: str = "standard"
    # Step 11: the return's filing status (single or QSS after a death), who has died before
    # this year, and costs of the first death the survivor pays this year.
    filing_status: FilingStatus | None = None
    deceased: tuple[str, ...] = ()
    survivor_benefit: Decimal = Decimal(0)  # Social Security survivor benefit (above own)
    inheritance_tax_paid: Decimal = Decimal(0)
    # Step 12: the spending strategy's amount (the plan's indexed spending when "fixed"), before
    # one-off items, housing and local costs, and the strategy rule that fired.
    base_spending: Decimal = Decimal(0)
    spending_rule: str = ""
    # Schema 26: health costs charged this year. Premiums by kind (the computed ones are charged
    # with the tax; the entered ones are inside `spending`), out-of-pocket (inside `spending`),
    # and who has no entry for their phase ("not entered", counted as 0).
    health_premiums: HealthPremiums = HealthPremiums()
    out_of_pocket: Decimal = Decimal(0)
    health_not_entered: tuple[str, ...] = ()
    one_off_spending: Decimal = Decimal(0)
    living_spending: Decimal = Decimal(0)
    budget: BudgetYear | None = None
    # Form 2555 per person who claims the exclusion this year (None: nobody claims).
    feie: FeieYear | None = None
    # Alternative holdings; None (and left out of the serialized row) on plans without any.
    alternatives: AlternativeYear | None = None
    trace: list[TraceEntry]

    @model_serializer(mode="wrap")
    def _omit_empty_alternatives(self, handler: SerializerFunctionWrapHandler) -> Any:
        out = handler(self)
        if isinstance(out, dict) and out.get("alternatives") is None:
            out.pop("alternatives", None)
        return out


class ProjectionSummary(Frozen):
    years: int
    lifetime_federal_tax: Decimal
    lifetime_additional_tax: Decimal
    lifetime_leftover_spent: Decimal = Decimal(0)  # working-year leftover spent
    lifetime_surplus_spent: Decimal = Decimal(0)  # non-working surplus spent
    lifetime_reinvested: Decimal = Decimal(0)  # all explicit reinvestment deposits
    shortfall_years: tuple[int, ...]
    first_rmd_year: int | None
    social_security_start: dict[str, int | None]
    ending_balance: SignedCents
    ending_balance_real: Decimal
    lifetime_aca_credit: Decimal
    lifetime_aca_cliff_loss: Decimal  # subsidy lost to the 400% FPL cliff
    lifetime_irmaa_surcharge: Decimal
    lifetime_cliff_costs: Decimal  # cliff loss + IRMAA surcharges
    near_cliff_years: tuple[int, ...]  # MAGI within the margin of a threshold
    over_aca_cliff_years: tuple[int, ...]
    medicaid_years: tuple[int, ...]  # someone Medicaid-eligible
    irmaa_years: tuple[int, ...]  # an IRMAA surcharge paid
    irmaa_missing_lookback_years: tuple[int, ...]  # premium years without lookback MAGI
    strategy: str  # the withdrawal policy and levers that ran
    lifetime_conversions: Decimal
    lifetime_harvested_gains: Decimal
    lifetime_qcds: Decimal
    lifetime_tax_and_cliff_cost: Decimal  # federal tax + cliff costs
    ending_pretax_balance: Decimal  # traditional IRA + plan pre-tax left at the end
    after_tax_ending_balance: Decimal  # ending balance - pre-tax left x terminal tax rate
    # Strategy objective (lower is better): federal tax + IRMAA surcharges - ACA credit received
    # + pre-tax left x terminal tax rate. A subsidy lost at the cliff or along the phase-out
    # counts as a cost here, which the reported cliff cost alone does not. Step 9b adds the local
    # net cost (local tax + asset taxes + health abroad - foreign tax credit).
    score: Decimal
    lifetime_local_tax: Decimal = Decimal(0)
    lifetime_foreign_tax_credit: Decimal = Decimal(0)
    lifetime_us_tax: Decimal = Decimal(0)  # federal - foreign tax credit
    lifetime_us_and_local_tax: Decimal = Decimal(0)
    # Years whose ACA MAGI is over the strategy's own cap (a share of the poverty line less a
    # buffer); empty when the strategy sets none.
    over_aca_target_years: tuple[int, ...] = ()
    lifetime_asset_tax: Decimal = Decimal(0)
    lifetime_local_health_cost: Decimal = Decimal(0)
    lifetime_mortgage_interest: Decimal = Decimal(0)
    lifetime_housing_cost: Decimal = Decimal(0)
    mortgage_paid_off_year: int | None = None
    mortgage_end_balance: Decimal = Decimal(0)
    locations_used: tuple[str, ...] = ()
    # Step 11: after-tax value to heirs (None: no heirs entered, or a needed value is null).
    deaths: dict[str, int] = Field(default_factory=dict)  # owner -> death year modelled
    gross_estate: Decimal | None = None
    net_to_heirs: Decimal | None = None
    net_to_heirs_real: Decimal | None = None
    tax_on_heirs: Decimal | None = None  # estate + inheritance + heirs' income tax
    # Form 2555: Schedule 1 line 8d summed over the years, and the years someone claims.
    lifetime_feie_exclusion: Decimal = Decimal(0)
    feie_years: tuple[int, ...] = ()
    # Schema 26: health premiums charged over the projection (by kind) and out-of-pocket.
    lifetime_health_premiums: Decimal = Decimal(0)
    lifetime_premiums_by_kind: dict[str, Decimal] = Field(default_factory=dict)
    lifetime_out_of_pocket: Decimal = Decimal(0)
    # Major-costs S9 (D2): each budget line summed over the rows, nominal and in start-year
    # dollars (each year's line / deflator, rounded per year). None: stored before S9.
    lifetime_budget: BudgetYear | None = None
    lifetime_budget_real: BudgetYear | None = None


class RmdOutlookYear(Frozen):
    year: int
    rmd: Cents
    rmd_base: Cents  # prior Dec 31 balance of the accounts with an RMD
    divisor: Decimal | None  # effective: base / RMD
    tax_free_zone: Decimal
    threshold_balance: Decimal | None  # zone x divisor: above it the RMD alone is taxed
    over: bool


class RmdOutlook(Frozen):
    """When RMDs alone make income taxable (the "RMD tax threshold")."""

    first_rmd_year: int | None
    first_rmd_age: int | None
    divisor_at_start: Decimal | None  # Uniform Lifetime Table, first RMD age
    tax_free_zone_at_start: Decimal | None  # deductions in the first RMD year
    threshold_balance: Decimal | None  # zone x divisor, nominal dollars of the first RMD year
    threshold_balance_real: Decimal | None  # in start-year dollars
    pretax_balance_now: Decimal  # RMD-subject balances at the start
    pretax_at_first_rmd: Decimal | None  # projected balance the first RMD is computed from
    threshold_year: int | None  # first year the RMD alone exceeds the tax-free zone
    years: tuple[RmdOutlookYear, ...]
    explanation: str
    rules: dict[str, str]


class TaxOutlook(Frozen):
    """Why tax never goes away: the first year tax appears in retirement and from when it stays.

    `permanent_tax_year` starts the longest run of retired years with income tax every year;
    `taxed_until` is its last year (the horizon end, or the year before pre-tax money and other
    taxable income no longer fill the tax-free zone)."""

    first_retired_year: int | None  # first year nobody works
    first_taxed_retired_year: int | None
    permanent_tax_year: int | None
    taxed_until: int | None
    tax_free_years: tuple[int, ...]
    explanation: str


class CandidateRun(Frozen):
    label: str
    strategy: StrategyPlan
    score: Decimal
    lifetime_federal_tax: Decimal
    lifetime_cliff_costs: Decimal
    lifetime_aca_credit: Decimal
    ending_balance: Decimal
    after_tax_ending_balance: Decimal
    shortfall_years: int
    # Years over the strategy's ACA MAGI cap (0 with no cap set).
    over_target_years: int = 0
    # After-tax ending balance down by more than the score saved against the baseline order.
    trade_off: bool = False


class StrategySearch(Frozen):
    """The tax-minimizing policy: every candidate it ran and the one kept."""

    objective: str
    candidates: tuple[CandidateRun, ...]
    chosen: str
    runner_up: str | None
    score_gap: Decimal | None
    reason: str
    search_space: str


class AccountInfo(Frozen):
    """Display facts of each account in the run (including a Roth IRA added for conversions)."""

    name: str
    owner: OwnerId
    kind: str
    employer: str = ""


class ProjectionResult(Frozen):
    scenario_name: str
    start_year: int
    end_year: int
    return_path: str
    inflation: Decimal
    rows: tuple[YearRow, ...]
    summary: ProjectionSummary
    account_info: dict[str, AccountInfo]
    rmd_outlook: RmdOutlook
    tax_outlook: TaxOutlook
    strategy_search: StrategySearch | None = None
    inheritance: InheritanceResult | None = None
