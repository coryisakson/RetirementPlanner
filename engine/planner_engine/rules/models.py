"""Pydantic v2 schema for `rules/<year>.yaml` tax-rule tables.

Every rule value is a `Leaf`: `{value, source, verified}` plus optional flags. A leaf whose value is
not yet confirmed from an official source is `value: null` with a `todo: "TODO(verify) ..."` note;
it validates, but any run that needs it is blocked (see `requirements.py`).

Money is `Decimal` dollars with at most two decimal places; rates are `Decimal` fractions in [0, 1]
(e.g. 0.0996 for 9.96%). No float ever enters the schema.
"""

from __future__ import annotations

import itertools
from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, ClassVar, Literal, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

SCHEMA_VERSION = 1
TODO_MARKER = "TODO(verify)"


def _check_money(v: Decimal) -> Decimal:
    if not v.is_finite():
        raise ValueError("money must be a finite number")
    if v < 0:
        raise ValueError("money must not be negative")
    exponent = v.as_tuple().exponent
    if isinstance(exponent, int) and exponent < -2:
        raise ValueError("money must have at most two decimal places (cents)")
    return v


def _check_rate(v: Decimal) -> Decimal:
    if not v.is_finite() or not Decimal(0) <= v <= Decimal(1):
        raise ValueError("rate must be a fraction between 0 and 1 (e.g. 0.0996 for 9.96%)")
    return v


def _check_url(v: str) -> str:
    if not v.startswith("https://"):
        raise ValueError("source must be an https:// URL")
    return v


Money = Annotated[Decimal, AfterValidator(_check_money)]
Rate = Annotated[Decimal, AfterValidator(_check_rate)]
SourceUrl = Annotated[str, AfterValidator(_check_url)]


class Strict(BaseModel):
    """Base for every schema model: unknown keys are errors, models are immutable."""

    model_config = ConfigDict(extra="forbid", frozen=True, strict=False)

    # Decimal fields named here are not inflation-scaled by `project_rules` (rates, percentages).
    UNSCALED: ClassVar[frozenset[str]] = frozenset()


class Leaf[T](Strict):
    """One sourced rule value."""

    value: T | None
    source: SourceUrl | None = None
    verified: date | None = None
    todo: str | None = None
    note: str | None = None
    # True when the value is inflation-indexed by law; projection scales indexed leaves only.
    indexed: bool = False
    # Set by projection: the last verified tax year this value was carried forward from.
    projected_from: int | None = None

    @model_validator(mode="after")
    def _sourced_or_todo(self) -> Self:
        if self.value is None:
            if not self.todo or TODO_MARKER not in self.todo:
                raise ValueError(f"null value needs a todo note containing '{TODO_MARKER}'")
        else:
            if self.source is None:
                raise ValueError("value is set but 'source' (https URL) is missing")
            if self.verified is None:
                raise ValueError("value is set but 'verified' (ISO date) is missing")
        return self

    @property
    def is_null(self) -> bool:
        return self.value is None


# --- Shared value shapes -------------------------------------------------------------------------


class FilingStatus(StrEnum):
    SINGLE = "single"
    MFJ = "mfj"
    MFS = "mfs"
    HOH = "hoh"
    QSS = "qss"  # qualifying surviving spouse


class ByStatus[T](Strict):
    single: T
    mfj: T
    mfs: T
    hoh: T
    qss: T

    def get(self, status: FilingStatus) -> T:
        value: T = getattr(self, status.value)
        return value


class Bracket(Strict):
    """Rate applying to taxable income over `over` up to the next bracket's `over`."""

    UNSCALED = frozenset({"rate"})
    over: Money
    rate: Rate


def _ascending(brackets: list[Bracket]) -> list[Bracket]:
    if not brackets or brackets[0].over != 0:
        raise ValueError("first bracket must start at over: 0")
    overs = [b.over for b in brackets]
    if overs != sorted(overs) or len(set(overs)) != len(overs):
        raise ValueError("bracket 'over' amounts must be strictly ascending")
    return brackets


Brackets = Annotated[list[Bracket], AfterValidator(_ascending)]


# --- Federal income tax --------------------------------------------------------------------------


class StandardDeduction(Strict):
    base: Leaf[ByStatus[Money]]
    # IRC 63(f): per aged/blind condition; married (mfj/mfs/qss) vs unmarried (single/hoh).
    additional_aged_or_blind_married: Leaf[Money]
    additional_aged_or_blind_unmarried: Leaf[Money]
    additional_aged_minimum_age: Leaf[int]
    dependent_minimum: Leaf[Money]
    dependent_earned_income_addon: Leaf[Money]


class SeniorThresholds(Strict):
    joint: Money
    other: Money


class SeniorDeduction(Strict):
    """OBBBA (P.L. 119-21) enhanced deduction for seniors, IRC 151(f)."""

    amount_per_eligible_person: Leaf[Money]
    minimum_age: Leaf[int]
    phaseout_magi_threshold: Leaf[SeniorThresholds]
    phaseout_rate: Leaf[Rate]
    first_tax_year: Leaf[int]
    last_tax_year: Leaf[int]
    married_must_file_jointly: Leaf[bool]
    requires_valid_ssn: Leaf[bool]


class PassiveLoss(Strict):
    """IRC 469(i): the special allowance for rental real estate with active participation."""

    allowance: Leaf[ByStatus[Money]]
    phaseout_start: Leaf[ByStatus[Money]]  # MAGI where the allowance starts to shrink
    phaseout_rate: Leaf[Rate]  # allowance lost per dollar of MAGI over the start


class Niit(Strict):
    rate: Leaf[Rate]
    threshold: Leaf[ByStatus[Money]]


class SsTaxabilityAmounts(Strict):
    single: Money
    hoh: Money
    qss: Money
    mfj: Money
    mfs_lived_apart: Money
    mfs_lived_with_spouse: Money


class SsTaxability(Strict):
    base_amount: Leaf[SsTaxabilityAmounts]
    adjusted_base_amount: Leaf[SsTaxabilityAmounts]
    first_tier_inclusion_rate: Leaf[Rate]
    max_inclusion_rate: Leaf[Rate]


class HousingLimitLocation(Strict):
    """One row of the IRS notice's table of adjusted housing limits (IRC 911(c)(2)(B)).

    `id` is the key a location profile uses to pick the row; `country` and `locations` are the
    row's text as printed in the notice.
    """

    id: Annotated[str, Field(pattern=r"^[A-Z]{2}-[a-z0-9-]+$")]
    country: str
    locations: Annotated[list[str], Field(min_length=1)]
    annual: Leaf[Money]  # "Limitation on Housing Expenses (full year)"
    daily: Leaf[Money]  # "Limitation on Housing Expenses (daily)"


def _unique_ids(rows: list[HousingLimitLocation]) -> list[HousingLimitLocation]:
    ids = [r.id for r in rows]
    if len(set(ids)) != len(ids):
        raise ValueError("housing limit location ids must be unique")
    return rows


class HousingLimits(Strict):
    """Location-specific housing limits that replace the general limit for listed locations."""

    notice: str  # e.g. "Notice 2026-25"
    locations: Annotated[list[HousingLimitLocation], AfterValidator(_unique_ids)]

    def find(self, location_id: str) -> tuple[int, HousingLimitLocation]:
        for i, row in enumerate(self.locations):
            if row.id == location_id:
                return i, row
        raise KeyError(f"no housing limit for location {location_id!r} in {self.notice}")


class Feie(Strict):
    max_exclusion: Leaf[Money]
    housing_base_pct_of_exclusion: Leaf[Rate]
    housing_max_pct_of_exclusion: Leaf[Rate]
    physical_presence_min_full_days: Leaf[int]
    housing_limits: HousingLimits


class TaxTableBand(Strict):
    """Tax Table rows `width` dollars wide covering taxable income in [at_least, less_than)."""

    at_least: Money
    less_than: Money
    width: Money

    @model_validator(mode="after")
    def _whole_rows(self) -> Self:
        span = self.less_than - self.at_least
        if self.width <= 0 or span <= 0 or span % self.width:
            raise ValueError("band must split [at_least, less_than) into rows of a positive width")
        return self


def _contiguous(bands: list[TaxTableBand]) -> list[TaxTableBand]:
    if not bands or bands[0].at_least != 0:
        raise ValueError("first tax table band must start at at_least: 0")
    if any(a.less_than != b.at_least for a, b in itertools.pairwise(bands)):
        raise ValueError("tax table bands must be contiguous")
    return bands


class TaxTable(Strict):
    """Form 1040 Tax Table layout: below `use_below` the tax is read from the table's row."""

    use_below: Money
    bands: Annotated[list[TaxTableBand], AfterValidator(_contiguous)]

    @model_validator(mode="after")
    def _covers(self) -> Self:
        if self.bands[-1].less_than != self.use_below:
            raise ValueError("tax table bands must end at use_below")
        return self


class SaltLimit(Strict):
    """IRC 164(b)(6)-(7): the limit on state and local taxes on Schedule A (half for MFS).

    Later years follow the statute, not the inflation assumption: the limit and the threshold are
    `statutory_increase` (1%) above the year before, and from `reverts_in_year` the limit is
    `reverted_limit` with no phasedown (see `rules.projection.salt_schedule`)."""

    limit: Leaf[Money]  # "applicable limitation amount"
    phasedown_threshold: Leaf[Money]  # modified AGI over this reduces the limit
    phasedown_rate: Leaf[Rate]
    floor: Leaf[Money]  # the reduction never takes the limit below this
    statutory_increase: Leaf[Rate]  # 164(b)(7)(A)(iii), (B)(ii)(III): 101% of the year before
    reverts_in_year: Leaf[int]  # 164(b)(7)(A)(iv), (B)(i): first year of the reverted limit
    reverted_limit: Leaf[Money]  # the limit from that year on, with no phasedown


class Itemized(Strict):
    """Schedule A amounts the mortgage strategy needs."""

    # IRC 163(h)(3)(F): home acquisition debt on which interest is deductible (half for MFS).
    mortgage_acquisition_debt_limit: Leaf[Money]
    salt: SaltLimit


class EstateTax(Strict):
    """Federal estate tax: IRC 2001(b)-(c) tentative tax, less the 2010 credit (the tentative tax
    on the applicable exclusion amount = basic exclusion + deceased spousal unused exclusion)."""

    basic_exclusion_amount: Leaf[Money]  # 2010(c)(3)
    rate_schedule: Leaf[Brackets]  # 2001(c), as marginal rates over each bracket start


class Federal(Strict):
    ordinary_brackets: Leaf[ByStatus[Brackets]]
    tax_table: Leaf[TaxTable]
    capital_loss_limit: Leaf[ByStatus[Money]]
    # IRC 121(b): gain excluded on the sale of a principal residence, by filing status.
    home_sale_exclusion: Leaf[ByStatus[Money]]
    passive_loss: PassiveLoss
    # IRC 168(c): recovery period (years) of residential rental property, straight line.
    rental_recovery_years: Leaf[Money]
    standard_deduction: StandardDeduction
    senior_deduction: SeniorDeduction
    ltcg_qd_brackets: Leaf[ByStatus[Brackets]]
    niit: Niit
    # IRC 1(h)(1)(F): the most a collectibles (28% rate) gain is taxed at.
    collectibles_max_rate: Leaf[Rate]
    ss_taxability: SsTaxability
    feie: Feie
    itemized: Itemized
    # IRC 2(a): years after the year of the spouse's death a surviving spouse with a dependent
    # child may file as a qualifying surviving spouse (joint return in the year of death).
    qualifying_surviving_spouse_years: Leaf[int]
    estate_tax: EstateTax


# --- Poverty guidelines, ACA, Medicaid -----------------------------------------------------------


class PovertyTable(Strict):
    """Guideline for household sizes 1..8 and the amount added per person beyond eight."""

    sizes_1_to_8: Annotated[list[Money], Field(min_length=8, max_length=8)]
    each_additional: Money


class PovertyGuidelines(Strict):
    guideline_year: int
    contiguous_48_and_dc: Leaf[PovertyTable]
    alaska: Leaf[PovertyTable]
    hawaii: Leaf[PovertyTable]


class AcaBand(Strict):
    """Household income as a fraction of FPL (1.33 = 133%); contribution % rises linearly."""

    UNSCALED = frozenset({"fpl_from", "fpl_to", "initial_pct", "final_pct"})
    fpl_from: Decimal
    fpl_to: Decimal
    initial_pct: Rate
    final_pct: Rate
    to_inclusive: bool = False


class CsrTier(Strict):
    """Silver-plan actuarial value for household income up to `max_fpl_pct` (1.50 = 150% FPL)."""

    UNSCALED = frozenset({"max_fpl_pct", "av_pct"})
    max_fpl_pct: Decimal
    av_pct: Rate


class CsrPatientShare(Strict):
    """Share of covered medical cost the patient pays on a silver plan at household income up to
    `max_fpl_pct` (1 - the tier's actuarial value)."""

    UNSCALED = frozenset({"max_fpl_pct", "patient_share"})
    max_fpl_pct: Decimal
    patient_share: Rate


class PatientCostShare(Strict):
    """Patient share by CSR tier (same bounds as `cost_sharing_reduction_tiers`) and above the
    last one, the standard silver plan."""

    UNSCALED = frozenset({"standard"})
    tiers: list[CsrPatientShare]
    standard: Rate


class Aca(Strict):
    applicable_percentage: Leaf[list[AcaBand]]
    lower_limit_fpl: Leaf[Decimal]
    # Cliff setting: True = no credit above `upper_limit_fpl`; a law scenario may switch it off.
    subsidy_cliff: Leaf[bool]
    upper_limit_fpl: Leaf[Decimal]
    required_contribution_pct: Leaf[Rate]
    excess_aptc_repayment_capped: Leaf[bool]
    # Cost-sharing-reduction silver tiers, ascending; above the last bound there is no CSR.
    cost_sharing_reduction_tiers: Leaf[list[CsrTier]]
    # Patient out-of-pocket share of medical cost by tier (opt-in law scenario `aca_cost_sharing`).
    cost_sharing_patient_share: Leaf[PatientCostShare]
    # ACA eligibility for a coverage year uses the guidelines published before open enrollment.
    poverty_guidelines_used: PovertyGuidelines


class Medicaid(Strict):
    """Federal floor of the Medicaid adult group (42 CFR 435.119) and the MAGI disregard."""

    adult_group_fpl: Leaf[Decimal]  # fraction of FPL, 1.33 = 133%
    income_disregard_fpl: Leaf[Decimal]  # 0.05 = 5 percentage points of FPL
    adult_group_min_age: Leaf[int]
    adult_group_age_under: Leaf[int]


# --- Medicare IRMAA ------------------------------------------------------------------------------


class IrmaaTier(Strict):
    """MAGI lower bound of the tier (None = from zero) and the monthly add-on per person."""

    magi_from: Money | None
    from_inclusive: bool
    part_b_monthly_adjustment: Money
    part_d_monthly_adjustment: Money


class IrmaaTiers(Strict):
    individual: list[IrmaaTier]
    joint: list[IrmaaTier]
    mfs_lived_with_spouse: list[IrmaaTier]


class Irmaa(Strict):
    part_b_standard_premium_monthly: Leaf[Money]
    part_b_deductible: Leaf[Money]
    tiers: Leaf[IrmaaTiers]
    magi_lookback_years: Leaf[int]


# --- RMDs ----------------------------------------------------------------------------------------


class RmdCohort(Strict):
    """Applicable age for owners born in [born_from, born_before)."""

    born_from: date | None
    born_before: date | None
    applicable_age: Leaf[Decimal]


class Beneficiaries(Strict):
    """Distributions after the owner's death (Treas. Reg. 1.401(a)(9)-3, -4, -5; T.D. 10001).
    Life expectancies use `distributions.sepp.single_life_table` (1.401(a)(9)-9(b))."""

    # -3(c)(3): the entire interest by the end of the year of the 10th anniversary of death.
    ten_year_rule_years: Leaf[int]
    # -4(e)(1)(v): a beneficiary not more than this many years younger is an EDB.
    eligible_max_years_younger: Leaf[int]
    # -4(e)(3): a child reaches the age of majority on the 21st birthday.
    age_of_majority: Leaf[int]


class Rmd(Strict):
    # Age -> distribution period. The last age applies to that age and over.
    uniform_lifetime_table: Leaf[dict[int, Decimal]]
    applicable_age_by_birth_date: list[RmdCohort]
    beneficiaries: Beneficiaries


# --- Distributions: early access, Roth, QCD, 72(t) -----------------------------------------------


class EarlyDistributions(Strict):
    """IRC 72(t): the additional tax on early distributions and its age-based exceptions."""

    additional_tax_rate: Leaf[Rate]
    penalty_free_age: Leaf[Decimal]  # 72(t)(2)(A)(i), 59.5
    # 72(t)(2)(A)(v): separation from service in or after the year this age is reached
    separation_from_service_age: Leaf[int]
    # 72(t)(10): qualified public safety employees, the earlier of the age or years of service
    public_safety_separation_age: Leaf[int]
    public_safety_years_of_service: Leaf[int]


class RothDistributions(Strict):
    """Qualified distributions (408A(d)(2), 402A(d)(2)) and conversion seasoning (408A(d)(3)(F))."""

    qualified_distribution_age: Leaf[Decimal]
    # Tax years in the period: a clock starting in tax year Y ends with tax year Y + years - 1.
    five_year_period_years: Leaf[int]


class Qcd(Strict):
    """Qualified charitable distributions, IRC 408(d)(8)."""

    minimum_age: Leaf[Decimal]
    annual_limit: Leaf[Money]  # per IRA owner


class Sepp(Strict):
    """Substantially equal periodic payments, IRC 72(t)(2)(A)(iv) and Notice 2022-6."""

    UNSCALED = frozenset({"federal_midterm_multiplier"})
    # Notice 2022-6 sec. 3.02(c): any rate not above the greater of this floor and the multiplier
    # times the federal mid-term rate for either of the two months before the first payment.
    interest_rate_floor: Leaf[Rate]
    federal_midterm_multiplier: Leaf[Decimal]
    # 72(t)(4): a modification before the later of this many years from the first payment and
    # the penalty-free age is recaptured.
    minimum_years: Leaf[int]
    # Notice 2022-6 Appendix A (ages 10 to 120; the last age applies to that age and over).
    uniform_lifetime_table: Leaf[dict[int, Decimal]]
    # Treas. Reg. 1.401(a)(9)-9(b) (Pub. 590-B Table I); the last age applies to that age and over.
    single_life_table: Leaf[dict[int, Decimal]]
    # Treas. Reg. 1.401(a)(9)-9(e) mortality rates, for the fixed annuitization method only.
    mortality_rates: Leaf[dict[int, Decimal]]


class Distributions(Strict):
    early: EarlyDistributions
    roth: RothDistributions
    qcd: Qcd
    sepp: Sepp


# --- Contribution limits -------------------------------------------------------------------------


class Contributions(Strict):
    elective_deferral_402g: Leaf[Money]
    catch_up_50_plus: Leaf[Money]
    catch_up_60_to_63: Leaf[Money]
    roth_catch_up_wage_threshold: Leaf[Money]
    defined_contribution_415c: Leaf[Money]
    compensation_limit_401a17: Leaf[Money]
    ira: Leaf[Money]
    ira_catch_up_50_plus: Leaf[Money]
    hsa_self_only: Leaf[Money]
    hsa_family: Leaf[Money]
    hsa_catch_up_55_plus: Leaf[Money]


# --- Social Security -----------------------------------------------------------------------------


class PiaBendPoints(Strict):
    first: Money
    second: Money


class PiaFactors(Strict):
    UNSCALED = frozenset({"below_first", "between", "above_second"})
    below_first: Rate
    between: Rate
    above_second: Rate


class EarningsTest(Strict):
    under_nra_annual: Money
    year_reaching_nra_annual: Money


class PercentFraction(Strict):
    """A fraction of one percent as the regulations write it, e.g. 5/9 of 1 percent."""

    numerator: Annotated[int, Field(ge=0)]
    denominator: Annotated[int, Field(gt=0)]

    @property
    def rate(self) -> Decimal:
        """The rate as a fraction (5/9 of 1% -> 0.00555...). Exact to 28 significant digits."""
        return Decimal(self.numerator) / (Decimal(self.denominator) * 100)


class _BirthCohort(Strict):
    """Birth dates in [born_from, born_before); None is open-ended."""

    born_from: date | None
    born_before: date | None

    def covers(self, birth_date: date) -> bool:
        return (self.born_from is None or birth_date >= self.born_from) and (
            self.born_before is None or birth_date < self.born_before
        )


class FullRetirementAgeCohort(_BirthCohort):
    years: Annotated[int, Field(ge=60, le=70)]
    months: Annotated[int, Field(ge=0, le=11)]


class DelayedCreditCohort(_BirthCohort):
    credit_per_month: PercentFraction


class EarlyReduction(Strict):
    """20 CFR 404.410(a): a rate for each of the first `first_months` months, then another."""

    first_months: Annotated[int, Field(gt=0)]
    first_rate_per_month: PercentFraction
    later_rate_per_month: PercentFraction


def _contiguous_cohorts[C: _BirthCohort](cohorts: list[C]) -> list[C]:
    if not cohorts:
        raise ValueError("at least one cohort is needed")
    for prev, nxt in itertools.pairwise(cohorts):
        if prev.born_before is None or prev.born_before != nxt.born_from:
            raise ValueError("cohorts must be in birth order with no gaps or overlaps")
    if cohorts[-1].born_before is not None:
        raise ValueError("the last cohort must be open-ended (born_before: null)")
    return cohorts


class Claiming(Strict):
    """Old-age benefit adjustment for the claiming age (20 CFR 404.409, 404.410, 404.313)."""

    earliest_age: Leaf[int]
    full_retirement_age: Leaf[
        Annotated[list[FullRetirementAgeCohort], AfterValidator(_contiguous_cohorts)]
    ]
    early_reduction: Leaf[EarlyReduction]
    delayed_credit: Leaf[Annotated[list[DelayedCreditCohort], AfterValidator(_contiguous_cohorts)]]
    delayed_credit_end_age: Leaf[int]


class Survivor(Strict):
    """Widow(er)'s benefits (20 CFR 404.335, 404.338, 404.409(b), 404.410(c))."""

    earliest_age: Leaf[int]  # 404.335(c)
    # 404.338(a): the insured person's PIA (raised by delayed credits the insured earned, (b)).
    benefit_share_of_pia: Leaf[Rate]
    # 404.338(c): if the insured claimed early, the amount they would receive, or this share of
    # the PIA, whichever is larger.
    reduced_floor_share_of_pia: Leaf[Rate]
    # 404.410(c)(1): months before FRA x this / months from age 60 to FRA.
    max_reduction: Leaf[Rate]
    full_retirement_age: Leaf[
        Annotated[list[FullRetirementAgeCohort], AfterValidator(_contiguous_cohorts)]
    ]


class SocialSecurity(Strict):
    cola: Leaf[Rate]
    wage_base: Leaf[Money]
    pia_bend_points: Leaf[PiaBendPoints]
    pia_factors: Leaf[PiaFactors]
    family_max_bend_points: Leaf[list[Money]]
    quarter_of_coverage: Leaf[Money]
    earnings_test_exempt: Leaf[EarningsTest]
    claiming: Claiming
    survivor: Survivor


# --- Root ----------------------------------------------------------------------------------------


class TaxRules(Strict):
    schema_version: Literal[1]
    tax_year: int
    status: Literal["verified", "projected"]
    projected_from: int | None = None
    federal: Federal
    poverty_guidelines: PovertyGuidelines
    aca: Aca
    medicaid: Medicaid
    irmaa: Irmaa
    rmd: Rmd
    distributions: Distributions
    contributions: Contributions
    social_security: SocialSecurity

    @model_validator(mode="after")
    def _status_consistent(self) -> Self:
        if (self.status == "projected") != (self.projected_from is not None):
            raise ValueError("'projected_from' is set exactly when status is 'projected'")
        return self
