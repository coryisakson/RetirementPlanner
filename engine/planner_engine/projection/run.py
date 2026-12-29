"""Multi-year projection of one scenario: calls the one-year step for each calendar year.

Per year (CLAUDE.md year order, inside `step_year`): wages, pensions and Social Security for
the year -> contributions -> RMDs -> spending need -> baseline withdrawal order, grossed up for
tax -> federal tax -> growth. December 31 balances, basis and Roth layers carry to the next
year.

Rule tables: a year with a verified `rules/<year>.yaml` uses it; a later year is projected from
the latest verified year before it by the inflation assumption and marked "projected".

Cliffs (step 8): each year's coverage is resolved per person (`CoveragePeriod`, defaulting to
employer while working and Medicare from 65), and the step evaluates the ACA credit, Medicaid and
IRMAA. IRMAA for premium year Y reads the IRMAA MAGI of Y - 2 from this projection, or from
`health.prior_magi` for years before the start.

Strategies (step 9a): the scenario's `strategy` picks the withdrawal policy, Roth conversions,
the 0% gains harvest and QCDs for each year (`projection.strategy`); "tax_minimizing" runs the
candidate search in `planner_engine.recommend.search` and returns the best run with the search
attached.

Locations and mortgage (step 9b): each year uses the location profile in force
(`Scenario.location_for`). A timeline profile adds the local income tax, asset taxes and health
abroad (`planner_engine.locations.tax`) to the cash need the withdrawals gross up for, scales the
baseline spending by its living-cost multiplier, applies the special regime in its years and
the treaty's Social Security exemption from US tax, and converts with the fixed FX path. Without
a timeline the step 8 `location` is used exactly as before (no local tax). A mortgage adds its
payments, escrow and any payoff (a strategy withdrawal from the chosen account) to spending,
and its interest and the prior year's US state and property taxes go on Schedule A.

Deaths and survivor years (step 11): a person's `death_year` is modelled at the end of that
year (a joint return that year). From the next year the survivor files single, or as a qualifying
surviving spouse for the rules' number of years with a dependent child (IRC 2(a)); the
decedent's wages, benefits and pension stop (a pension continues at the survivor share); the
survivor receives the larger of their own and the widow(er)'s Social Security benefit; spending
is scaled by the survivor share; the decedent's accounts pass by beneficiary designation
(default: the spouse, who treats them as their own, so RMDs follow the survivor's age; or keeps
an inherited IRA) with taxable accounts stepped up; parts designated to other heirs leave the
household; the survivor pays any local inheritance tax on what they received the next year.
At the end of the projection (the last death, or the horizon end when no death year is entered:
both are then treated as dying at its end) the final estate passes to the heirs
(`planner_engine.inheritance`). Plans with no death year and no heirs project exactly as before.
"""

from __future__ import annotations

import calendar
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from planner_engine.accounts.contributions import ContributionInput
from planner_engine.accounts.growth import GrowthRecord
from planner_engine.accounts.models import (
    SS_REINVEST_ID,
    SS_REINVEST_NAME,
    Account,
    AlternativeAccount,
    CashAccount,
    EmployerPlan,
    InheritedFrom,
    OwnerId,
    TaxableAccount,
    TraditionalIra,
    is_ss_reinvest,
)
from planner_engine.accounts.money import ZERO, cents
from planner_engine.accounts.withdrawals import WithdrawalRecord
from planner_engine.cliffs.csr import csr_patient_share
from planner_engine.cliffs.irmaa import MagiSource
from planner_engine.cliffs.year import HealthYear, PersonHealthYear
from planner_engine.inheritance.analyze import EstateContext, death_event, summarize
from planner_engine.inheritance.models import DeathEvent
from planner_engine.locations.models import LocationProfile
from planner_engine.locations.tax import (
    DomicileTaxResult,
    IncomeByType,
    LocalYearInput,
    LocalYearResult,
    PersonFacts,
    PropertyTaxResult,
    domicile_tax_year,
    home_tax_away,
    income_by_type,
    local_year,
    need,
    none_result,
    property_tax_year,
)
from planner_engine.markets.allocation import year_mixes
from planner_engine.markets.fx import FixedFxPath, FxPath, PathFxPath
from planner_engine.markets.returns import (
    AssetClass,
    FixedReturnPath,
    InflationIndex,
    MixReturns,
    ReturnPath,
    YearlyPath,
)
from planner_engine.projection.feie import election_notes, feie_person_year
from planner_engine.projection.models import (
    AccountInfo,
    AccountPlan,
    AlternativeYear,
    BudgetYear,
    HealthPhase,
    HealthPremiums,
    IncomeLines,
    PersonPlan,
    PhaseHealthCosts,
    ProjectionResult,
    ProjectionSummary,
    PropertyPlan,
    Scenario,
    ThresholdLine,
    WithdrawalLine,
    YearRow,
    sum_budgets,
)
from planner_engine.projection.outlook import (
    income_waterfall,
    rmd_outlook,
    rmd_subject_balance,
    tax_outlook,
)
from planner_engine.projection.property_sale import home_sale_exclusion, sale_of
from planner_engine.projection.rental import (
    PassiveYear,
    RentalLine,
    depreciation_this_year,
    is_rented,
    passive_year,
    recovery_years,
    rental_line,
)
from planner_engine.projection.social_security import (
    benefit_for_year,
    earnings_test,
    survivor_benefit_for_year,
)
from planner_engine.projection.strategy import (
    aca_cap,
    add_conversion_targets,
    describe,
    first_rmd_years,
    year_conversion,
    year_policy,
    year_qcds,
)
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.projection import project_rules
from planner_engine.rules.requirements import Feature, RulesBlockedError, check_runnable
from planner_engine.step import (
    Household,
    LocalHook,
    PersonYear,
    PropertySaleInput,
    YearInput,
    YearResult,
    step_year,
)
from planner_engine.strategies.mortgage import MortgageYear, amortize
from planner_engine.strategies.withdrawal_order import WithdrawalRequest
from planner_engine.tax.common import TraceEntry, show
from planner_engine.tax.federal import TaxResult
from planner_engine.tax.inputs import TaxInput
from planner_engine.tax.itemized import ItemizedFacts
from planner_engine.withdrawals.policy import SpendingPolicy, SpendYear

# Projected rule years shared by every RuleBook in the process (Monte Carlo runs thousands of
# projections on the same verified rules): (id of the verified base, year, inflation) -> (base,
# projected). The base object is kept so its id is not reused; projection is deterministic.
_PROJECTED: dict[tuple[int, int, Decimal], tuple[TaxRules, TaxRules]] = {}
_PROJECTED_MAX = 4096


def _projected(base: TaxRules, year: int, inflation: Decimal) -> TaxRules:
    key = (id(base), year, inflation)
    hit = _PROJECTED.get(key)
    if hit is not None and hit[0] is base:
        return hit[1]
    out = project_rules(base, year, inflation)
    if len(_PROJECTED) >= _PROJECTED_MAX:
        _PROJECTED.clear()
    _PROJECTED[key] = (base, out)
    return out


class RuleBook:
    """Verified rule years, projecting later years on demand (cached)."""

    def __init__(self, verified: Sequence[TaxRules], inflation: Decimal) -> None:
        if not verified:
            raise ValueError("no verified tax rules given")
        if any(r.status != "verified" for r in verified):
            raise ValueError("give verified rule years only; later years are projected here")
        self.verified = {r.tax_year: r for r in verified}
        self.inflation = inflation
        self._cache: dict[int, TaxRules] = {}

    def for_year(self, year: int) -> TaxRules:
        if year in self.verified:
            return self.verified[year]
        if year not in self._cache:
            base = [y for y in self.verified if y < year]
            if not base:
                first = min(self.verified)
                raise ValueError(f"no tax rules for {year}: the first verified year is {first}")
            self._cache[year] = _projected(self.verified[max(base)], year, self.inflation)
        return self._cache[year]


def _work_fraction(person: PersonPlan, year: int) -> Decimal:
    """Share of the year worked: whole months before the retirement date (part months count by
    days)."""
    if not person.wages:
        return ZERO
    ret = person.retirement_date
    if ret is None or year < ret.year:
        return Decimal(1)
    if year > ret.year:
        return ZERO
    days = calendar.monthrange(ret.year, ret.month)[1]
    return (Decimal(ret.month - 1) + Decimal(ret.day - 1) / days) / 12


def _index(rate: Decimal, years: int) -> Decimal:
    return (Decimal(1) + rate) ** years


def _contribution(
    plan: AccountPlan,
    account: Account,
    year: int,
    scenario: Scenario,
    fraction: Decimal,
    infl: InflationIndex,
) -> ContributionInput | None:
    c = plan.contributions
    if c is None:
        return None
    # No deferrals or match into the plan of an employer the owner has left (each plan has its
    # own separation year; an old employer's plan stops while the current one continues).
    if (
        isinstance(account, EmployerPlan)
        and account.separation_year is not None
        and year > account.separation_year
    ):
        return None
    scale = infl(year - scenario.start_year) if c.indexed else 1
    if c.while_working:
        scale *= fraction
    if c.end_year is not None and year > c.end_year:
        scale = 0
    extras = [e for e in c.extra if e.start_year <= year <= e.end_year]
    if not scale and not extras:
        return None
    employee, employer, after_tax, amount = (
        c.employee_deferral * scale,
        c.employer * scale,
        c.after_tax * scale,
        c.amount * scale,
    )
    for e in extras:
        es = infl(year - scenario.start_year) if e.indexed else 1
        if c.while_working:
            es *= fraction
        employee += e.employee_deferral * es
        employer += e.employer * es
        after_tax += e.after_tax * es
        amount += e.amount * es
    out = ContributionInput(
        account_id=plan.account.id,
        employee_deferral=cents(employee),
        employer=cents(employer),
        after_tax=cents(after_tax),
        amount=cents(amount),
        hsa_coverage=c.hsa_coverage,
        # Explicit Medicare periods only; the age-65 default is not treated as enrollment here.
        medicare_enrolled=any(
            h.person == plan.account.owner and h.kind == "medicare" and h.covers(year)
            for h in scenario.health.coverage
        ),
    )
    total = out.employee_deferral + out.employer + out.after_tax + out.amount
    return out if total else None


def _hsa_medical_caps(
    plans: dict[str, AccountPlan],
    accounts: list[Account],
    year: int,
    fractions: Mapping[OwnerId, Decimal],
    medical: Decimal,
    health_index: Decimal,
) -> dict[str, Decimal]:
    """Per HSA, the most it pays toward the year's `medical` while its owner works.

    The cap is indexed with the health index (the health inflation assumption, else the
    spending index). `fraction` is the owner's share of the year worked
    (the same `_work_fraction` the contributions use), so the cap is `medical - (medical - cap) *
    fraction`: the plain cap while working all year, none after retirement. It does not depend on
    the contribution (which may be zero, ended or not tied to work).
    """
    out: dict[str, Decimal] = {}
    for acct in accounts:
        plan = plans.get(acct.id)
        if plan is None or plan.contributions is None or acct.kind != "hsa":
            continue
        cap = plan.contributions.hsa_medical_while_working
        fraction = fractions.get(acct.owner, ZERO)
        if cap is None or not fraction:
            continue
        cap_now = min(cents(cap * health_index), medical)
        out[acct.id] = max(cents(medical - (medical - cap_now) * fraction), ZERO)
    return out


@dataclass(frozen=True)
class _HealthCosts:
    """The year's user-entered health costs, nominal dollars."""

    out_of_pocket: Decimal
    employer: Decimal  # employee share of an employer plan, while working
    extra: Decimal  # entered premiums retired before 65 and at 65 and over
    not_entered: tuple[str, ...]  # who has no entry for their phase this year
    trace: list[TraceEntry]


def _health_phase(age: int, working: bool) -> HealthPhase:
    return "working" if working else ("age_65_plus" if age >= 65 else "before_65")


def _health_costs(
    scenario: Scenario,
    people: Mapping[OwnerId, PersonPlan],
    alive: Sequence[OwnerId],
    fractions: Mapping[OwnerId, Decimal],
    person_health: Sequence[PersonHealthYear],
    year: int,
    health_index: Decimal,
    separate_rate: bool = False,
) -> _HealthCosts:
    """Premiums and out-of-pocket the household entered for each person's phase this year
    (working / retired before 65 / 65 and over), indexed with the health inflation assumption
    (the spending index when unset).

    Out-of-pocket: when anyone alive has an entry for their phase, the entries are the household's
    out-of-pocket (a blank counts as 0) and `spending.medical_annual` is not added on top, so
    nothing is counted twice; with no entry the old household figure applies. The working-phase
    premium is the employee share and is charged while the person is on employer coverage."""
    entries = {c.person: c for c in scenario.health.costs}
    coverage = {h.owner: h.coverage for h in person_health}
    oop = ZERO
    employer = ZERO
    extra = ZERO
    any_oop = False
    missing: list[str] = []
    lines: dict[str, Decimal] = {}
    for o in alive:
        phase = _health_phase(year - people[o].birth_date.year, fractions[o] > 0)
        costs = entries[o].phase(phase) if o in entries else PhaseHealthCosts()
        if costs.premium_annual is None:
            missing.append(f"{o} {phase} premium")
        else:
            amount = cents(costs.premium_annual * health_index)
            if phase == "working":
                if coverage.get(o) == "employer":
                    employer += amount
                    lines[f"employer_premium_{o}"] = amount
            else:
                extra += amount
                lines[f"extra_premium_{o}"] = amount
        if costs.out_of_pocket_annual is None:
            missing.append(f"{o} {phase} out-of-pocket")
        else:
            any_oop = True
            amount = cents(costs.out_of_pocket_annual * health_index)
            oop += amount
            lines[f"out_of_pocket_{o}"] = amount
    household = scenario.spending.medical_annual
    if not any_oop and household:
        oop = cents(household * health_index)
        lines["medical_annual"] = oop
    trace: list[TraceEntry] = []
    if lines:
        index_line = {"health_index" if separate_rate else "spending_index": health_index}
        trace.append(
            TraceEntry(
                step="health_costs_entered",
                description="Health costs you entered, by each person's phase (working, retired "
                "before 65, 65 and over), start-year dollars x the health inflation index when "
                "that assumption is set, else the spending index. Out-of-pocket "
                "comes from the phase entries when anyone has one, else from the household "
                "medical figure (never both). The planner adds the computed premiums "
                "(ACA, Medicare Part B, IRMAA) separately",
                lines=lines | index_line,
            )
        )
    return _HealthCosts(oop, employer, extra, tuple(missing), trace)


def _initial_accounts(scenario: Scenario) -> list[Account]:
    out: list[Account] = []
    people = scenario.people
    for plan in scenario.accounts:
        a = plan.account
        if plan.current_employer and isinstance(a, EmployerPlan):
            ret = people[a.owner].retirement_date
            a = a.model_copy(update={"separation_year": ret.year if ret else None})
        out.append(a)
    return out


def medicare_start(birth_date: date) -> tuple[int, int]:
    """(year, month) Medicare starts at 65: the birthday month, or the month before when the
    birthday is on the 1st."""
    year, month = birth_date.year + 65, birth_date.month
    if birth_date.day == 1:
        year, month = (year - 1, 12) if month == 1 else (year, month - 1)
    return year, month


def _medicare_months(birth_date: date, year: int) -> int:
    start_year, start_month = medicare_start(birth_date)
    if year < start_year:
        return 0
    return 12 if year > start_year else 13 - start_month


def _person_health(
    scenario: Scenario,
    owner: str,
    person: PersonPlan,
    year: int,
    working: bool,
    infl: InflationIndex,
) -> PersonHealthYear:
    period = next(
        (c for c in scenario.health.coverage if c.person == owner and c.covers(year)), None
    )
    eligible_months = _medicare_months(person.birth_date, year)
    if period is not None:
        kind = period.kind
    elif eligible_months:
        kind = "medicare"
    else:
        kind = "employer" if working else "other"
    age = year - person.birth_date.year
    part_d = period.part_d if period is not None else True
    if kind == "medicare":
        months = eligible_months or 12  # before 65 only when entered (e.g. disability)
        return PersonHealthYear(
            owner=owner, age=age, part_d=part_d, coverage="medicare", medicare_months=months
        )
    if kind == "aca":
        assert period is not None and period.slcsp_annual is not None
        aca_months = tuple(range(1, 13 - eligible_months))
        index = infl(year - scenario.start_year) if period.indexed else Decimal(1)
        premium = period.premium_annual
        label = "aca" if not eligible_months else ("aca -> medicare" if aca_months else "medicare")
        return PersonHealthYear(
            owner=owner,
            age=age,
            part_d=part_d,
            coverage=label,
            aca_months=aca_months,
            slcsp_annual=cents(period.slcsp_annual * index),
            premium_annual=cents(premium * index) if premium is not None else None,
            medicare_months=eligible_months,
        )
    return PersonHealthYear(owner=owner, age=age, part_d=part_d, coverage=kind)


def regime_state(
    scenario: Scenario, profile: LocationProfile, year: int
) -> tuple[bool, int | None, str]:
    """(active, regime year 1.., why) of the profile's special regime in `year`.

    The regime runs `duration_years` from its `start_year`, or from the first year of the
    unbroken timeline run at this profile; it applies only when every checklist item is ticked.
    After it ends the profile's normal (post-regime) settings apply."""
    r = profile.special_regime
    if r is None:
        return False, None, ""
    here = scenario.location_for(year)
    if here is None or here.id != profile.id:
        return False, None, f"{r.name}: not living at {profile.name or profile.id} in {year}"
    missing = [c.label for c in r.checklist if not c.ticked]
    if missing:
        return False, None, f"{r.name} not applied: not ticked: " + "; ".join(missing)
    start = r.start_year or scenario.segment_start(year) or scenario.start_year
    tl = scenario.location_timeline
    if (
        r.start_year is None
        and scenario.in_tax_home_entry(year)
        and len(tl) > 1
        and tl[1].location_id == profile.id
    ):
        # The years before a first entry at the same place: the move (and the regime's clock)
        # is that entry's, as before the plan location became an entry.
        start = tl[1].start_year
    if year < start:
        return False, None, f"{r.name} starts in {start}"
    duration = need(r.duration_years, profile, "special_regime.duration_years", year, r.name)
    n = year - start + 1
    if n > duration:
        return False, None, f"{r.name} ended after {duration} years ({start + duration - 1})"
    return True, n, f"{r.name}: year {n} of {duration} (from {start})"


def _local_hook(
    scenario: Scenario,
    profile: LocationProfile,
    year: int,
    fx: FxPath,
    people_facts: tuple[PersonFacts, ...],
    pensions: Decimal,
    social_security: Decimal,
    account_value: Decimal,
    home_value: Decimal,
    home_here: bool,
    joint: bool,
    property_taxes: list[PropertyTaxResult],
    domicile: LocationProfile | None = None,
) -> LocalHook:
    active, n, why = regime_state(scenario, profile, year)
    segment = scenario.segment_index(year)
    sofa_exempt = segment is not None and scenario.location_timeline[segment].sofa_exemption
    inp = LocalYearInput(
        year=year,
        profile=profile,
        joint=joint,
        people=people_facts,
        usd_per_unit=fx.usd_per_unit(year, profile.currency),
        inflation=scenario.assumptions.inflation,
        start_year=scenario.start_year,
        regime_active=active,
        regime_year=n,
        regime_note=why,
        account_value=account_value,
        home_value=home_value,
        home_here=home_here,
        home_assessed_ratio=scenario.home.assessed_ratio
        if scenario.home is not None
        else Decimal(1),
    )

    def hook(
        tax_input: TaxInput,
        tax: TaxResult,
        records: Sequence[WithdrawalRecord],
        growth: Sequence[GrowthRecord],
    ) -> LocalYearResult:
        income = income_by_type(
            tax_input, tax, records, growth, pensions=pensions, social_security=social_security
        )
        result = local_year(inp, income, tax.income_tax, tax.total_income, tax.taxable_income)
        result = _with_property_taxes(result, property_taxes)
        if sofa_exempt:
            result = _sofa_exempt(result)
        if domicile is not None and domicile.id != profile.id:
            result = _domicile_step(
                scenario, domicile, year, joint, people_facts, income, tax, result
            )
        return result

    return hook


def _domicile_step(
    scenario: Scenario,
    domicile: LocationProfile,
    year: int,
    joint: bool,
    people_facts: tuple[PersonFacts, ...],
    income: IncomeByType,
    tax: TaxResult,
    result: LocalYearResult,
) -> LocalYearResult:
    """`result` plus the domicile state's income tax on this year's income (USD, no regime,
    assets or home: only its income tax counts)."""
    dom_inp = LocalYearInput(
        year=year,
        profile=domicile,
        joint=joint,
        people=people_facts,
        usd_per_unit=Decimal(1),
        inflation=scenario.assumptions.inflation,
        start_year=scenario.start_year,
    )
    dom = domicile_tax_year(
        domicile, dom_inp, income, tax.income_tax, tax.total_income, tax.taxable_income
    )
    return _with_domicile_tax(result, dom)


def _extras_hook(
    scenario: Scenario,
    year: int,
    people_facts: tuple[PersonFacts, ...],
    pensions: Decimal,
    social_security: Decimal,
    joint: bool,
    property_taxes: list[PropertyTaxResult],
    domicile: LocationProfile | None,
) -> LocalHook:
    """Years with no location timeline in force: no local tax is run (as before), but owned
    properties and the domicile state still owe their taxes. A neutral local result carries
    only those lines."""

    def hook(
        tax_input: TaxInput,
        tax: TaxResult,
        records: Sequence[WithdrawalRecord],
        growth: Sequence[GrowthRecord],
    ) -> LocalYearResult:
        result = _with_property_taxes(none_result(None), property_taxes)
        if domicile is not None:
            income = income_by_type(
                tax_input, tax, records, growth, pensions=pensions, social_security=social_security
            )
            result = _domicile_step(
                scenario, domicile, year, joint, people_facts, income, tax, result
            )
        return result

    return hook


def _sofa_exempt(r: LocalYearResult) -> LocalYearResult:
    """SOFA exemption: no local health premiums, no local income tax and so no foreign tax
    credit. Asset taxes stay. Applied where the local result is made, so the cash need, the
    row, the lifetime sums and the score all follow."""
    return r.model_copy(
        update={
            "income_tax_local": ZERO,
            "income_tax": ZERO,
            "foreign_tax_credit": ZERO,
            "health_cost_local": ZERO,
            "health_cost": ZERO,
            "net_cost": r.asset_tax,
            "trace": [
                *r.trace,
                TraceEntry(
                    step="sofa_exemption",
                    description="SOFA exemption elected for this segment: local health "
                    "premiums, local income tax and the foreign tax credit are set to zero "
                    f"(computed before the exemption: health {r.health_cost}, local income "
                    f"tax {r.income_tax}, credit {r.foreign_tax_credit})",
                ),
            ],
        }
    )


def _thresholds(
    status: FilingStatus, rules: TaxRules, res: YearResult
) -> tuple[ThresholdLine, ...]:
    """Bracket edges (taxable income) and the cliff lines (MAGI) for the chart."""
    out: list[ThresholdLine] = []
    brackets = rules.federal.ordinary_brackets.value
    if brackets is not None:
        for b in brackets.get(status)[1:]:
            out.append(
                ThresholdLine(
                    key=f"bracket_{b.rate * 100:.0f}",
                    label=f"{b.rate * 100:.0f}% bracket starts",
                    basis="taxable_income",
                    amount=b.over,
                )
            )
    gains = rules.federal.ltcg_qd_brackets.value
    if gains is not None:
        table = gains.get(status)
        if len(table) > 1:
            out.append(
                ThresholdLine(
                    key="ltcg_0_top",
                    label="0% gains bracket ends",
                    basis="taxable_income",
                    amount=table[1].over,
                )
            )
    if res.cliffs is not None:
        for h in res.cliffs.headroom:
            if h.threshold is not None:
                out.append(
                    ThresholdLine(key=h.cliff, label=h.label, basis="magi", amount=h.threshold)
                )
    return tuple(out)


def _row(
    scenario: Scenario,
    year: int,
    rules: TaxRules,
    res: YearResult,
    start: list[Account],
    working: dict[str, bool],
    wages: Decimal,
    extra_trace: list[TraceEntry],
    profile: LocationProfile | None = None,
    mortgage: MortgageYear | None = None,
    housing: Decimal = ZERO,
    escrow: tuple[Decimal, Decimal] = (ZERO, ZERO),  # charged in housing; its property tax
    status: FilingStatus | None = None,
    deceased: tuple[str, ...] = (),
    survivor_benefit: Decimal = ZERO,
    inheritance_tax_paid: Decimal = ZERO,
    deflator: Decimal | None = None,
    base_spending: Decimal = ZERO,
    spending_rule: str = "",
    health_in: _HealthCosts | None = None,
    out_of_pocket: Decimal = ZERO,
    one_off: Decimal = ZERO,
    living_spending: Decimal = ZERO,
) -> YearRow:
    status = status or scenario.filing_status
    lines: dict[tuple[str, str, str], list[Decimal]] = {}
    by_treatment: dict[str, Decimal] = {}
    for w in res.withdrawals:
        for p in w.pieces:
            key = (w.account_id, w.purpose, p.treatment.value)
            acc = lines.setdefault(key, [ZERO, ZERO])
            acc[0] += p.amount
            acc[1] += p.taxable
            by_treatment[p.treatment.value] = by_treatment.get(p.treatment.value, ZERO) + p.amount
    withdrawals = tuple(
        WithdrawalLine(account_id=k[0], purpose=k[1], treatment=k[2], amount=v[0], taxable=v[1])
        for k, v in lines.items()
    )
    tax = res.tax
    ti = res.tax_input
    if deflator is None:
        deflator = _index(scenario.assumptions.inflation, year - scenario.start_year)
    effective = (
        (tax.total_tax / tax.total_income).quantize(Decimal("0.0001"))
        if (tax.total_income > 0)
        else ZERO
    )
    end = {a.id: a.total for a in res.accounts}
    trace = [
        *extra_trace,
        *res.trace,
        TraceEntry(
            step="tax_summary",
            description="Federal tax: income tax (line 16) + NIIT + additional tax on early "
            "distributions; effective rate = federal tax / total income (line 9)",
            lines={
                "total_income": tax.total_income,
                "agi": tax.agi,
                "taxable_income": tax.taxable_income,
                "income_tax": tax.income_tax,
                "niit": tax.niit.tax,
                "additional_tax": tax.additional_tax_on_early_distributions,
                "federal_tax": tax.total_tax,
                "effective_rate": effective,
                "marginal_rate": tax.marginal_ordinary_rate,
            },
        ),
        *tax.trace,
    ]
    alt_year = _alternative_year(res, start)
    cf = res.cash_flow
    assert res.cliffs is not None
    loc = res.local
    credit = loc.foreign_tax_credit if loc is not None else ZERO
    hc = res.health_charge
    entered = health_in if health_in is not None else _HealthCosts(ZERO, ZERO, ZERO, (), [])
    premiums = HealthPremiums(
        aca_gross=hc.aca_gross,
        aca_credit=hc.aca_credit,
        aca_net=hc.aca_net,
        medicare_part_b=hc.medicare_part_b,
        irmaa=hc.irmaa,
        employer=entered.employer,
        extra=entered.extra,
        computed=hc.total,
        total=hc.total + entered.employer + entered.extra,
    )
    local_costs = (loc.asset_tax + loc.health_cost) if loc is not None else ZERO
    income_taxes = tax.total_tax - credit + (loc.income_tax if loc is not None else ZERO)
    spending_lines = cf.spending + hc.total + local_costs
    wealth_tax = loc.asset_taxes.get("financial_assets", ZERO) if loc is not None else ZERO
    budget = BudgetYear(
        living=living_spending,
        one_off=one_off,
        inheritance_tax=inheritance_tax_paid,
        health_premiums=premiums.total,
        out_of_pocket=out_of_pocket,
        housing=housing,
        local_costs=local_costs,
        spending_lines=spending_lines,
        income_taxes=income_taxes,
        total=spending_lines + income_taxes,
        property_tax=(loc.asset_tax - wealth_tax) if loc is not None else ZERO,
        wealth_tax=wealth_tax,
        health_abroad=loc.health_cost if loc is not None else ZERO,
        escrow=escrow[0],
        escrow_property_tax=escrow[1],
    )
    return YearRow(
        year=year,
        ages={o: year - p.birth_date.year for o, p in scenario.people.items()},
        rules_status=rules.status,
        rules_projected_from=rules.projected_from,
        deflator=deflator,
        working=working,
        income=IncomeLines(
            wages=wages,
            taxable_wages=ti.wages,
            social_security=cf.social_security,
            taxable_social_security=tax.taxable_social_security,
            pension=cf.pension,
            interest=ti.taxable_interest,
            ordinary_dividends=ti.ordinary_dividends,
            qualified_dividends=ti.qualified_dividends,
            capital_gains=ti.long_term_capital_gain + ti.collectible_gain,
            taxable_distributions=sum((w.ordinary_income for w in res.withdrawals), ZERO),
            rental_income=ti.rental_income,
            depreciation_recapture=ti.unrecaptured_section_1250_gain,
        ),
        withdrawals=withdrawals,
        withdrawals_total=sum((w.amount for w in res.withdrawals), ZERO),
        withdrawals_by_treatment=by_treatment,
        rmd_required=sum((g.required for g in res.rmd_groups), ZERO),
        rmds={r.account_id: r.amount for r in res.rmds},
        contributions=sum((c.accepted for c in res.contributions), ZERO),
        contributions_from_household=cf.contributions_paid,
        spending=cf.spending,
        total_spending=cf.spending + cf.leftover_spent + cf.surplus_spent,
        leftover_spent=cf.leftover_spent,
        surplus_spent=cf.surplus_spent,
        sale_proceeds_spent=cf.sale_proceeds_spent,
        reinvested=sum(cf.reinvested.values(), ZERO),
        reinvested_by_source=dict(cf.reinvested),
        agi=tax.agi,
        taxable_income=tax.taxable_income,
        income_tax=tax.income_tax,
        niit=tax.niit.tax,
        additional_tax=tax.additional_tax_on_early_distributions,
        federal_tax=tax.total_tax,
        effective_rate=effective,
        marginal_rate=tax.marginal_ordinary_rate,
        marginal_preferential_rate=tax.marginal_preferential_rate,
        penalties=res.penalties,
        growth=sum((g.growth for g in res.growth), ZERO),
        surplus=cf.surplus - cf.surplus_spent,  # what is left after the spending above
        surplus_deposited=cf.reinvested.get("surplus", ZERO),
        shortfall=res.shortfall,
        shortfall_flag=res.shortfall > 0,
        start_balances={a.id: a.total for a in start},
        end_balances=end,
        end_total=sum(end.values(), ZERO),
        cliffs=res.cliffs,
        thresholds=_thresholds(status, rules, res),
        conversions=res.conversions,
        conversion_ceiling=res.conversion_ceiling,
        harvested_gains=res.harvested_gains,
        qcds=res.cash_flow.qcds,
        pretax_room=res.pretax_room,
        rmd_base=sum((r.prior_balance for r in res.rmds), ZERO),
        waterfall=income_waterfall(res, rules, status),
        location_id=profile.id if profile is not None else None,
        location_name=(profile.name or profile.id) if profile is not None else "",
        currency=loc.currency if loc is not None else "USD",
        usd_per_unit=loc.usd_per_unit if loc is not None else Decimal(1),
        regime=loc.regime if loc is not None else None,
        local_tax=loc.income_tax if loc is not None else ZERO,
        local_tax_local=loc.income_tax_local if loc is not None else ZERO,
        foreign_tax_credit=credit,
        us_tax=tax.total_tax - credit,
        asset_tax=loc.asset_tax if loc is not None else ZERO,
        unknown_costs=list(loc.unknown) if loc is not None else [],
        local_health_cost=loc.health_cost if loc is not None else ZERO,
        local=loc,
        mortgage=mortgage,
        housing_cost=housing,
        itemized_deductions=res.itemized.total if res.itemized is not None else None,
        deduction_kind=tax.deduction_kind,
        filing_status=status,
        deceased=deceased,
        survivor_benefit=survivor_benefit,
        inheritance_tax_paid=inheritance_tax_paid,
        base_spending=base_spending,
        spending_rule=spending_rule,
        health_premiums=premiums,
        out_of_pocket=out_of_pocket,
        health_not_entered=entered.not_entered,
        one_off_spending=one_off,
        living_spending=living_spending,
        budget=budget,
        feie=res.feie,
        alternatives=alt_year,
        trace=trace,
    )


def _alternative_year(res: YearResult, start: list[Account]) -> AlternativeYear | None:
    alts = [a for a in res.accounts if a.kind == "alternative"]
    if not alts:
        return None
    sales = [w for w in res.withdrawals if w.account_kind == "alternative"]
    return AlternativeYear(
        balance_start=sum((a.total for a in start if a.kind == "alternative"), ZERO),
        balance_end=sum((a.total for a in alts), ZERO),
        sale_proceeds=sum((w.amount for w in sales), ZERO),
        sale_cost=sum((w.trace.lines.get("sale_cost", ZERO) for w in sales), ZERO),
        gain_collectible=sum((w.collectible_gain for w in sales), ZERO),
        gain_property=sum((w.capital_gain for w in sales), ZERO),
        tax_attributable=res.alt_tax_attributable,
    )


def _to_survivor(
    a: Account, survivor: str, decedent_birth: date, death_year: int, inherited: bool
) -> Account:
    """An account (or part) passing to the surviving spouse at the end of `death_year`."""
    update: dict[str, object] = {"owner": survivor}
    if isinstance(a, (TaxableAccount, AlternativeAccount)):
        update["cost_basis"] = a.balance  # IRC 1014(a)(1): basis = value at death
    if isinstance(a, EmployerPlan):
        # The survivor never worked for that employer: no still-working exception and no rule of
        # 55 for them (the separation year is the death year at the latest).
        sep = a.separation_year if a.separation_year is not None else death_year
        update["separation_year"] = min(sep, death_year)
        update["still_working_rmd_exception"] = False
    if inherited and isinstance(a, (TraditionalIra, EmployerPlan)):
        update["inherited_from"] = InheritedFrom(birth_date=decedent_birth, death_year=death_year)
    return a.model_copy(update=update)


def _year_hook(
    scenario: Scenario,
    year: int,
    years_in: int,
    infl: InflationIndex,
    fx: FxPath,
    profile: LocationProfile | None,
    in_timeline: bool,
    accounts: Sequence[Account],
    alive: Sequence[str],
    ss_start: dict[str, int | None],
    pys: dict[str, PersonYear],
) -> LocalHook | None:
    """The year's local-tax hook for the people's facts `pys` (None: no local tax or extras).
    The home's property tax is charged once, in every year it is owned: at the location in force
    when the household lives there, else at its own location (`home_tax_away`), and an entered
    escrow property tax replaces the calculated one."""
    here = profile if in_timeline else None
    away = _home_tax_away(scenario, year, years_in, infl, fx, here)
    hook = _base_year_hook(
        scenario, year, years_in, infl, fx, here, accounts, alive, ss_start, pys, away is not None
    )
    if hook is None:
        return None
    escrow_tax = _escrow_home_tax(scenario, year, years_in, infl)
    if away is None and escrow_tax is None:
        return hook
    base = hook

    def with_home(
        tax_input: TaxInput,
        tax: TaxResult,
        records: Sequence[WithdrawalRecord],
        growth: Sequence[GrowthRecord],
    ) -> LocalYearResult:
        r = base(tax_input, tax, records, growth)
        if away is not None:
            r = _with_home_tax_away(r, away)
        if escrow_tax is not None:
            r = _escrow_replaces_home_tax(r, escrow_tax)
        return r

    return with_home


def _base_year_hook(
    scenario: Scenario,
    year: int,
    years_in: int,
    infl: InflationIndex,
    fx: FxPath,
    profile: LocationProfile | None,
    accounts: Sequence[Account],
    alive: Sequence[str],
    ss_start: dict[str, int | None],
    pys: dict[str, PersonYear],
    home_away: bool,
) -> LocalHook | None:
    """The local-tax hook before the home's tax away from it and the escrow rule."""
    if profile is not None:
        home = scenario.home
        home_value = _home_value(scenario, year, years_in, infl)
        return _local_hook(
            scenario,
            profile,
            year,
            fx,
            tuple(
                PersonFacts(
                    owner=o,
                    age=year - py.birth_date.year,
                    social_security=py.social_security_benefits,
                    social_security_start=ss_start[o],
                )
                for o, py in pys.items()
            ),
            sum((py.pension for py in pys.values()), ZERO),
            sum((py.social_security_benefits for py in pys.values()), ZERO),
            sum((x.total for x in accounts), ZERO),
            home_value,
            home is not None and home.location_id == profile.id,
            len(alive) == 2,
            _property_tax(scenario, year, _property_values(scenario, year, years_in, infl)),
            _domicile_profile(scenario),
        )
    if scenario.properties or scenario.domicile_state_id is not None or home_away:
        # No timeline segment in force: no local tax is run, but the home, owned properties and
        # the domicile state still owe theirs.
        return _extras_hook(
            scenario,
            year,
            tuple(
                PersonFacts(
                    owner=o,
                    age=year - py.birth_date.year,
                    social_security=py.social_security_benefits,
                    social_security_start=ss_start[o],
                )
                for o, py in pys.items()
            ),
            sum((py.pension for py in pys.values()), ZERO),
            sum((py.social_security_benefits for py in pys.values()), ZERO),
            len(alive) == 2,
            _property_tax(scenario, year, _property_values(scenario, year, years_in, infl)),
            _domicile_profile(scenario),
        )
    return None


def _reinvest_account(scenario: Scenario) -> tuple[TaxableAccount, dict[AssetClass, Decimal]]:
    """The ring-fenced account for reinvested Social Security and its asset mix: the scenario's
    `ss_reinvest_asset_mix`, else the mix of the plan's first taxable account, else 60% stocks and
    40% bonds (the form's default for a new account). Empty, with no basis; it takes the
    brokerage's yields so it is taxed like a taxable account of the same kind."""
    plan = next((p for p in scenario.accounts if isinstance(p.account, TaxableAccount)), None)
    like = plan.account if plan is not None else None
    assert like is None or isinstance(like, TaxableAccount)
    mix = scenario.ss_reinvest_asset_mix
    if mix is None:
        mix = plan.mix if plan is not None else {"stocks": Decimal("0.6"), "bonds": Decimal("0.4")}
    account = TaxableAccount(
        id=SS_REINVEST_ID,
        name=SS_REINVEST_NAME,
        owner="taxpayer",
        dividend_yield=like.dividend_yield if like is not None else ZERO,
        qualified_dividend_share=like.qualified_dividend_share if like is not None else Decimal(1),
        realized_gain_yield=like.realized_gain_yield if like is not None else ZERO,
    )
    return account, dict(mix)


def _owners_for_step(accounts: Sequence[Account], survivor: str | None) -> list[Account]:
    """The step keys its one person "taxpayer": a surviving spouse's accounts are relabelled
    for the step and back afterwards (`_owners_back`)."""
    if survivor != "spouse":
        return list(accounts)
    return [a.model_copy(update={"owner": "taxpayer"}) for a in accounts]


def _owners_back(accounts: Sequence[Account], survivor: str | None) -> list[Account]:
    if survivor != "spouse":
        return list(accounts)
    return [a.model_copy(update={"owner": "spouse"}) for a in accounts]


def _indexed_value(
    scenario: Scenario,
    value: Decimal,
    growth: Decimal | None,
    years_in: int,
    infl: InflationIndex | None,
) -> Decimal:
    """A start-year market value indexed to `years_in` years on (inflation unless `growth`)."""
    if growth is None and infl is not None:
        return cents(value * infl(years_in))
    g = growth if growth is not None else scenario.assumptions.inflation
    return cents(value * _index(g, years_in))


def _home_value(
    scenario: Scenario, year: int, years_in: int, infl: InflationIndex | None = None
) -> Decimal:
    home = scenario.home
    if home is None or (home.sold_year is not None and year >= home.sold_year):
        return ZERO
    return _indexed_value(scenario, home.value, home.growth, years_in, infl)


def _property_values(
    scenario: Scenario, year: int, years_in: int, infl: InflationIndex | None
) -> tuple[tuple[PropertyPlan, Decimal], ...]:
    """Each owned property with its indexed value this year (zero from `sold_year`); same growth
    pattern as `_home_value`."""
    out: list[tuple[PropertyPlan, Decimal]] = []
    for prop in scenario.properties:
        if prop.sold_year is not None and year >= prop.sold_year:
            value = ZERO
        else:
            value = _indexed_value(scenario, prop.value, prop.growth, years_in, infl)
        out.append((prop, value))
    return tuple(out)


def _sale_account(chosen: str | None, accounts: Sequence[Account]) -> str | None:
    """Where a sale's net proceeds are reinvested: the chosen taxable or cash account while it is
    still there; None: the proceeds are spent (the default)."""
    if chosen is not None and any(
        a.id == chosen and isinstance(a, (TaxableAccount, CashAccount)) for a in accounts
    ):
        return chosen
    return None


def _property_sales(
    scenario: Scenario,
    year: int,
    years_in: int,
    infl: InflationIndex | None,
    rules: TaxRules,
    status: FilingStatus,
    accounts: Sequence[Account],
    depreciation: dict[str, Decimal],
) -> tuple[PropertySaleInput, ...]:
    """The home and properties whose `sold_year` is this year, as sales the step taxes and
    deposits (`property_sale.sale_of`): price = the value indexed to the sale year."""
    out: list[PropertySaleInput] = []

    def abroad(location_id: str) -> tuple[str, ...]:
        if _profile_by_id(scenario, location_id).us_resident:
            return ()
        return ("foreign-located: USD as entered, foreign tax on the gain is not modelled",)

    home = scenario.home
    if home is not None and home.sold_year == year:
        dest = _sale_account(home.sale_proceeds_to, accounts)
        out.append(
            sale_of(
                id="home",
                label="the home",
                account_id=dest,
                reinvest_pct=home.sale_reinvest_pct,
                price=_indexed_value(scenario, home.value, home.growth, years_in, infl),
                selling_cost_pct=home.selling_cost_pct,
                basis=home.purchase_basis if home.purchase_basis is not None else home.value,
                exclusion_cap=home_sale_exclusion(rules, status)
                if home.primary_residence
                else ZERO,
                notes=(
                    "the 2-of-5-year test is not modelled; the household needs no "
                    "replacement home in the model",
                    *abroad(home.location_id),
                ),
            )
        )
    for prop in scenario.properties:
        if prop.sold_year != year:
            continue
        dest = _sale_account(prop.sale_proceeds_to, accounts)
        out.append(
            sale_of(
                id=prop.id,
                label=prop.label,
                account_id=dest,
                reinvest_pct=prop.sale_reinvest_pct,
                price=_indexed_value(scenario, prop.value, prop.growth, years_in, infl),
                selling_cost_pct=prop.selling_cost_pct,
                basis=prop.purchase_basis if prop.purchase_basis is not None else prop.value,
                exclusion_cap=ZERO,
                depreciation_taken=depreciation.get(prop.id, ZERO),
                notes=(
                    "no IRC 121 exclusion on a property; IRC 1031 is not modelled",
                    *abroad(prop.location_id),
                ),
            )
        )
    return tuple(out)


def _rental_year(
    scenario: Scenario,
    year: int,
    years_in: int,
    infl: InflationIndex,
    rules: TaxRules,
    status: FilingStatus,
    magi: Decimal,
    suspended: Decimal,
    depreciation: dict[str, Decimal],
) -> tuple[list[RentalLine], PassiveYear | None, list[TraceEntry]]:
    """The year's rental lines per rented property, the passive-loss result for the whole rental
    activity (None: no rental this year and nothing to release) and their trace entries."""
    props = scenario.properties
    values = _property_values(scenario, year, years_in, infl)
    taxes = {t.property_id: t for t in _property_tax(scenario, year, values)}
    lines: list[RentalLine] = []
    trace: list[TraceEntry] = []
    for prop in props:
        if not is_rented(prop, year):
            continue
        years = recovery_years(rules)
        tax = taxes.get(prop.id)
        line = rental_line(
            prop,
            rent_index=infl(years_in)
            if prop.rent_growth is None
            else _index(prop.rent_growth, years_in),
            expense_index=infl(years_in),
            property_tax=tax.tax if tax is not None else ZERO,
            depreciation=depreciation_this_year(prop, depreciation.get(prop.id, ZERO), years),
        )
        lines.append(line)
        foreign = not _profile_by_id(scenario, prop.location_id).us_resident
        trace.append(
            TraceEntry(
                step=f"rental:{prop.id}",
                description=f"Rental of {prop.label}: rent x 12 x index, less vacancy, expenses "
                "(indexed with inflation), the property tax and straight-line depreciation "
                "(full-year convention) is the net rental income, before the passive-loss "
                "limit; the cash is rent less vacancy and expenses (property tax is a local "
                "cost, depreciation is not cash)"
                + ("; foreign tax on this rental is not modelled (US tax only)" if foreign else ""),
                rules={"federal.rental_recovery_years": show(years)},
                lines={
                    "gross_rent": line.gross_rent,
                    "vacancy": line.vacancy,
                    "expenses": line.expenses,
                    "property_tax": line.property_tax,
                    "depreciation": line.depreciation,
                    "net_income": line.net_income,
                    "taxable_income": line.net_income,
                    "cash": line.cash,
                },
            )
        )
    sold_now = any(p.sold_year == year and p.rented and p.monthly_rent > 0 for p in props)
    release = sold_now and not any(is_rented(p, year) for p in props)
    if not lines and not (release and suspended > 0):
        return lines, None, trace
    passive = passive_year(
        net_income=sum((x.net_income for x in lines), ZERO),
        suspended=suspended,
        magi=magi,
        release=release,
        status=status,
        rules=rules,
    )
    pl = rules.federal.passive_loss
    trace.append(
        TraceEntry(
            step="rental_passive",
            description="Passive-loss rules (IRC 469(i)), all rentals as one activity: a net "
            "loss is allowed up to the allowance less 50% of MAGI over the phase-out start "
            "(prior-year MAGI), the rest is suspended; suspended loss offsets later net rental "
            "income and is released in the year the last rented property is sold. Rental income "
            "is not earned income; it counts as net investment income",
            rules={
                "federal.passive_loss.allowance": show(pl.allowance.value),
                "federal.passive_loss.phaseout_start": show(pl.phaseout_start.value),
                "federal.passive_loss.phaseout_rate": show(pl.phaseout_rate.value),
            },
            lines={
                "net_income": passive.net_income,
                "magi": passive.magi,
                "allowance": passive.allowance,
                "allowed_loss": passive.allowed_loss,
                "used_suspended": passive.used_suspended,
                "released": passive.released,
                "taxable_income": passive.taxable_income,
                "suspended_end": passive.suspended_end,
            },
        )
    )
    return lines, passive, trace


def _estate_properties(
    scenario: Scenario, year: int, years_in: int, infl: InflationIndex | None, half: bool = False
) -> tuple[tuple[str, str, Decimal], ...]:
    """Properties in the estate at a death (id, label, indexed MARKET value; the decedents' half
    at a first death). Sold properties have zero value and are left out; rented ones count."""
    return tuple(
        (p.id, p.label, cents(v / 2) if half else v)
        for p, v in _property_values(scenario, year, years_in, infl)
        if v > 0
    )


def _domicile_profile(scenario: Scenario) -> LocationProfile | None:
    if scenario.domicile_state_id is None:
        return None
    profiles = {p.id: p for p in scenario.locations}
    if scenario.location is not None:
        profiles.setdefault(scenario.location.id, scenario.location)
    return profiles[scenario.domicile_state_id]


def _property_tax(
    scenario: Scenario, year: int, values: tuple[tuple[PropertyPlan, Decimal], ...]
) -> list[PropertyTaxResult]:
    profiles = {p.id: p for p in scenario.locations}
    if scenario.location is not None:
        profiles.setdefault(scenario.location.id, scenario.location)
    home = scenario.home
    home_here = home is not None and (home.sold_year is None or year < home.sold_year)
    out: list[PropertyTaxResult] = []
    for prop, value in values:
        if value <= 0:
            continue
        r = property_tax_year(
            profiles[prop.location_id],
            prop.id,
            prop.label,
            value,
            year,
            # Rented with rent: taxed (a Schedule E expense). Rent 0: not taxed here, as before.
            prop.rented and prop.monthly_rent == 0,
            prop.assessed_ratio,
        )
        if home is not None and home_here and prop.location_id == home.location_id:
            r = r.model_copy(
                update={
                    "note": TraceEntry(
                        step=f"property_same_place_as_home:{prop.id}",
                        description=f"{prop.label} is in the same place as the home; if it is "
                        "the same property, remove it so it is not taxed twice",
                    )
                }
            )
        out.append(r)
    return out


def _with_property_taxes(r: LocalYearResult, taxes: list[PropertyTaxResult]) -> LocalYearResult:
    """Add the per-property taxes to a year's local result: asset taxes, total, cash cost,
    trace and unknowns."""
    if not taxes:
        return r
    charged = {f"property_tax:{t.property_id}": t.tax for t in taxes if t.trace.lines}
    added = sum(charged.values(), ZERO)
    return r.model_copy(
        update={
            "asset_taxes": {**r.asset_taxes, **charged},
            "asset_tax": r.asset_tax + added,
            "net_cost": r.net_cost + added,
            "trace": [*r.trace, *(t.trace for t in taxes), *(t.note for t in taxes if t.note)],
            "unknown": [*r.unknown, *(t.unknown for t in taxes if t.unknown)],
        }
    )


def _home_tax_away(
    scenario: Scenario,
    year: int,
    years_in: int,
    infl: InflationIndex,
    fx: FxPath,
    here: LocationProfile | None,
) -> PropertyTaxResult | None:
    """The home's own-location property tax in a year it is owned and the household lives
    elsewhere (or nowhere on the timeline). None: no home, sold, or living at it."""
    home = scenario.home
    if home is None or (here is not None and here.id == home.location_id):
        return None
    value = _home_value(scenario, year, years_in, infl)
    if value <= 0:
        return None
    p = _profile_by_id(scenario, home.location_id)
    return home_tax_away(p, value, home.assessed_ratio, year, fx.usd_per_unit(year, p.currency))


def _escrow_home_tax(
    scenario: Scenario, year: int, years_in: int, infl: InflationIndex
) -> Decimal | None:
    """The escrow's property tax this year when it is the home's bill: a mortgage with an
    entered escrow property tax and a home owned this year (None otherwise)."""
    m = scenario.mortgage
    if m is None or m.escrow_property_tax <= 0 or not _home_owned(scenario, year):
        return None
    return cents(m.escrow_property_tax * (infl(years_in) if m.escrow_indexed else 1))


def _home_owned(scenario: Scenario, year: int) -> bool:
    """The plan has a home and it is not sold before or in `year`."""
    home = scenario.home
    return home is not None and (home.sold_year is None or year < home.sold_year)


def _with_home_tax_away(r: LocalYearResult, t: PropertyTaxResult) -> LocalYearResult:
    """Add the home's tax away from it as `asset_taxes["home_property"]` (the same key as at
    home: one property tax for the home, in Housing)."""
    charged = {"home_property": t.tax} if t.unknown is None else {}
    return r.model_copy(
        update={
            "asset_taxes": {**r.asset_taxes, **charged},
            "asset_tax": r.asset_tax + t.tax,
            "net_cost": r.net_cost + t.tax,
            "trace": [*r.trace, t.trace],
            "unknown": [*r.unknown, *([t.unknown] if t.unknown else [])],
        }
    )


def _escrow_replaces_home_tax(r: LocalYearResult, escrow_tax: Decimal) -> LocalYearResult:
    """Property tax is charged once. The escrow property tax the user entered is the real bill
    (charged in Housing with the escrow), so the calculated home property tax is dropped, and so
    is a calculated one left unknown."""
    calculated = r.asset_taxes.get("home_property")
    unknown = [u for u in r.unknown if not u.startswith("home_property")]
    if calculated is None and len(unknown) == len(r.unknown):
        return r
    dropped = calculated or ZERO
    return r.model_copy(
        update={
            "asset_taxes": {k: v for k, v in r.asset_taxes.items() if k != "home_property"},
            "asset_tax": r.asset_tax - dropped,
            "net_cost": r.net_cost - dropped,
            "trace": [
                *r.trace,
                TraceEntry(
                    step="home_property_in_escrow",
                    description="Property tax is charged once: the escrow property tax you "
                    "entered is the home's real bill (in Housing), so the calculated property "
                    "tax is not charged",
                    lines={
                        "calculated_property_tax": dropped,
                        "escrow_property_tax": escrow_tax,
                    },
                ),
            ],
            "unknown": unknown,
        }
    )


def _home_is_us(scenario: Scenario) -> bool:
    home = scenario.home
    return home is not None and _profile_by_id(scenario, home.location_id).us_resident


def _with_domicile_tax(r: LocalYearResult, d: DomicileTaxResult) -> LocalYearResult:
    """Add the domicile state's income tax to a year's local result: income tax, cash cost, trace
    and unknowns. The foreign tax credit is not touched (no credit applies to this tax)."""
    return r.model_copy(
        update={
            "income_tax": r.income_tax + d.tax,
            "net_cost": r.net_cost + d.tax,
            "trace": [*r.trace, d.trace],
            "unknown": [*r.unknown, *([d.unknown] if d.unknown else [])],
        }
    )


def _prior_us_salt(scenario: Scenario, loc: LocalYearResult | None) -> Decimal:
    """State and local tax paid last year that Schedule A can take: US-resident years' income
    tax, the domicile state's income tax while abroad, and the property tax on the home and on
    owned properties located in US profiles, wherever the household lives (foreign real property
    tax is excluded, IRC 164(b)(6))."""
    if loc is None:
        return ZERO
    us_props = {
        f"property_tax:{p.id}"
        for p in scenario.properties
        if _profile_by_id(scenario, p.location_id).us_resident
        and not (p.rented and p.monthly_rent > 0)  # a Schedule E expense, not Schedule A
    }
    properties = sum((v for k, v in loc.asset_taxes.items() if k in us_props), ZERO)
    home = loc.asset_taxes.get("home_property", ZERO) if _home_is_us(scenario) else ZERO
    if loc.us_resident:
        return loc.income_tax + home + properties
    return domicile_tax_of(loc) + home + properties


def _profile_by_id(scenario: Scenario, profile_id: str) -> LocationProfile:
    profiles = {p.id: p for p in scenario.locations}
    if scenario.location is not None:
        profiles.setdefault(scenario.location.id, scenario.location)
    return profiles[profile_id]


def domicile_tax_of(r: LocalYearResult | None) -> Decimal:
    """The domicile state income tax already inside `r.income_tax` (zero when none)."""
    if r is None:
        return ZERO
    return sum(
        (
            t.lines.get("income_tax", ZERO)
            for t in r.trace
            if t.step.startswith("domicile_income_tax:")
        ),
        ZERO,
    )


def project(
    scenario: Scenario, verified_rules: Sequence[TaxRules], returns: ReturnPath | None = None
) -> ProjectionResult:
    """Project `scenario` year by year. Pure and deterministic.

    `returns` defaults to the scenario's fixed returns. Raises `RulesBlockedError` when a year
    needs a null rule value, and `ValueError` for inputs the engine cannot run. A tax-minimizing
    withdrawal strategy runs every candidate and returns the best (with `strategy_search`).
    A `location` covers the years before the first timeline entry (`Scenario.with_tax_home`).
    """
    scenario = scenario.with_tax_home()
    if scenario.strategy.withdrawal.kind == "tax_minimizing":
        from planner_engine.recommend.search import tax_minimizing

        return tax_minimizing(scenario, verified_rules, returns)
    return project_fixed(scenario, verified_rules, returns)


def project_fixed(
    scenario: Scenario, verified_rules: Sequence[TaxRules], returns: ReturnPath | None = None
) -> ProjectionResult:
    """`project` for a fixed (not searched) strategy."""
    scenario = scenario.with_tax_home()
    a = scenario.assumptions
    path: ReturnPath = returns or FixedReturnPath(a.returns)
    # Alternative holdings have no asset mix: they earn their own assumption return (MixReturns).
    mixes = {p.account.id: p.mix for p in scenario.accounts if p.account.kind != "alternative"}
    accounts = add_conversion_targets(scenario, _initial_accounts(scenario), mixes)
    if scenario.ss_claim_early_reinvest:
        # The benefit is invested only here: a taxable account of the projection (not of the saved
        # plan) that every withdrawal policy draws last.
        ss_account, ss_mix = _reinvest_account(scenario)
        accounts.append(ss_account)
        mixes[SS_REINVEST_ID] = ss_mix
    account_returns = MixReturns(
        path,
        mixes,
        alt_inflation=a.inflation,
        fixed={
            p.account.id: p.return_override
            for p in scenario.accounts
            if p.return_override is not None
        },
    )
    if isinstance(path, YearlyPath) and path.end_year < scenario.horizon_end:
        raise ValueError(
            f"{path.label}: returns end in {path.end_year}, before the plan's last year "
            f"{scenario.horizon_end}"
        )
    # Step 12: a path with its own inflation indexes spending, wages, benefits and costs by
    # it (tax rules stay indexed by the inflation assumption); with fixed returns this is
    # (1 + inflation) ** years exactly as before.
    infl = InflationIndex(path, a.inflation, scenario.start_year)
    health_infl = (
        InflationIndex(path, a.health_inflation, scenario.start_year)
        if a.health_inflation is not None
        else None
    )
    book = RuleBook(verified_rules, a.inflation)
    people = scenario.people
    if scenario.never_claim_social_security:
        # One choke point: with no Social Security entries, no own, spousal or survivor benefit
        # is computed. The scenario itself keeps the entered PIAs and claim ages.
        people = {o: p.model_copy(update={"social_security": None}) for o, p in people.items()}
    elif scenario.ss_claim_early_reinvest:
        # One choke point: everyone with a PIA claims at 62y0m. A copy only; the scenario keeps
        # the saved claim ages. People already receiving a benefit are unchanged.
        people = {
            o: p.model_copy(
                update={
                    "social_security": p.social_security.model_copy(
                        update={"claim_age_years": 62, "claim_age_months": 0}
                    )
                }
            )
            if p.social_security is not None and p.social_security.pia_monthly is not None
            else p
            for o, p in people.items()
        }
    strategy = scenario.strategy
    cap = aca_cap(strategy)
    rmd_years: dict[str, int] | None = None
    try:
        rmd_years = first_rmd_years(scenario, book.for_year(scenario.start_year))
    except RulesBlockedError:
        if strategy.roth_conversion.kind != "none":
            raise
    start_accounts = list(accounts)
    # Explicit reinvestment of a non-working year's surplus: the plan's "Reinvest surplus" target,
    # or (bracket fill "past the need", whose label says so) the first taxable account.
    surplus_target = (
        scenario.reinvest_surplus_to
        if scenario.reinvest_surplus
        else next(
            (x.id for x in accounts if isinstance(x, TaxableAccount) and not is_ss_reinvest(x)),
            None,
        )
        if any(
            w.kind == "bracket_fill" and w.fill_beyond_need
            for w in (strategy.withdrawal, *strategy.withdrawal_by_location.values())
        )
        else None
    )
    rules_used: dict[int, TaxRules] = {}
    plans = {p.account.id: p for p in scenario.accounts}
    prior_wages: dict[str, Decimal | None] = {o: None for o in people}
    rows: list[YearRow] = []
    ss_start: dict[str, int | None] = {o: None for o in people}
    health = scenario.health
    household_size = health.household_size or len(people)
    irmaa_magi: dict[int, Decimal] = {}  # IRMAA MAGI by tax year, from this projection
    fx: FxPath = FixedFxPath(dict(a.fx))
    if isinstance(path, YearlyPath) and path.has_fx:
        fx = PathFxPath(FixedFxPath(dict(a.fx)), path, scenario.start_year)
    mortgage_years = (
        {y.year: y for y in amortize(scenario.mortgage, scenario.start_year, scenario.horizon_end)}
        if scenario.mortgage is not None
        else {}
    )
    prior_us_salt = ZERO
    rental_suspended = ZERO  # suspended passive loss, carried year to year
    rental_depreciation: dict[str, Decimal] = {}  # depreciation taken so far, per property
    # Step 11: deaths, survivor years and the estate.
    deaths = scenario.deaths
    estate = scenario.estate
    horizon = scenario.horizon_end
    events: list[DeathEvent] = []
    dsue = ZERO  # first decedent's unused exclusion (portability)
    survivor_costs: dict[int, Decimal] = {}  # year -> inheritance tax the survivor pays
    estate_ctx = EstateContext(
        estate=estate,
        births={o: p.birth_date for o, p in people.items()},
        names={x.id: x.name or x.id for x in start_accounts},
        rates={},
        rules_for=book.for_year,
        inflation=a.inflation,
        start_year=scenario.start_year,
    )

    def alive_in(owner: str, y: int) -> bool:
        return owner not in deaths or y <= deaths[owner]

    def pension_for(p: PersonPlan, years_in: int, year: int) -> Decimal:
        if p.pension is None or year < p.pension.start_year:
            return ZERO
        k = p.pension
        return cents(k.annual * infl(years_in)) if k.indexed else k.annual

    spend = scenario.spending.strategy
    spend_start = spend.start_year or next(
        (
            y
            for y in range(scenario.start_year, horizon + 1)
            if all(_work_fraction(p, y) == 0 for p in people.values())
        ),
        horizon + 1,
    )
    policy = (
        SpendingPolicy(spend, max(spend_start, scenario.start_year))
        if spend.kind != "fixed"
        else None
    )
    prior_return: Decimal | None = None
    allocation = scenario.allocation
    retire_year = (
        allocation.retirement_year
        if allocation is not None and allocation.retirement_year is not None
        else next(
            (
                y
                for y in range(scenario.start_year, horizon + 1)
                if all(_work_fraction(p, y) == 0 for p in people.values())
            ),
            horizon + 1,
        )
    )

    for year in range(scenario.start_year, horizon + 1):
        rules = book.for_year(year)
        rules_used[year] = rules
        if allocation is not None:
            # Step 12b: the household allocation's mix per account, from this year's balances.
            account_returns.by_account[year] = year_mixes(
                allocation.share(year, scenario.start_year, retire_year),
                allocation.placement,
                accounts,
                mixes,
            )
        years_in = year - scenario.start_year
        alive = [o for o in people if alive_in(o, year)]
        deceased = tuple(o for o in people if o not in alive)
        survivor = alive[0] if deceased and len(alive) == 1 else None
        status = scenario.filing_status
        qcd_giving = {o: v for o, v in year_qcds(scenario, year, rules).items() if o in alive}
        trace: list[TraceEntry] = [
            TraceEntry(
                step="rules",
                description=f"Tax rules {year}: "
                + (
                    "verified"
                    if rules.status == "verified"
                    else f"projected from {rules.projected_from} at {a.inflation} inflation"
                ),
                rules={"inflation": show(a.inflation)},
            )
        ]
        if survivor is not None:
            first_death = max(deaths[o] for o in deceased)
            status = FilingStatus.SINGLE
            if estate.survivor_dependent_child:
                check_runnable(rules, [Feature.SURVIVOR_FILING])
                qss_years = rules.federal.qualifying_surviving_spouse_years.value
                assert qss_years is not None
                if year - first_death <= qss_years:
                    status = FilingStatus.QSS
            trace.append(
                TraceEntry(
                    step="survivor_year",
                    description=f"{', '.join(deceased)} died at the end of {first_death}; "
                    f"{survivor} files {status.value} (joint return in the year of death; "
                    "qualifying surviving spouse only with a dependent child, IRC 2(a))",
                    rules={
                        "federal.qualifying_surviving_spouse_years": show(
                            rules.federal.qualifying_surviving_spouse_years.value
                        )
                    },
                )
            )
        fractions = {o: _work_fraction(p, year) if o in alive else ZERO for o, p in people.items()}
        if scenario.never_claim_social_security:
            trace.append(
                TraceEntry(
                    step="never_claim_social_security",
                    description="Social Security is switched off by the plan setting: no own, "
                    "spousal or survivor benefit is paid to anyone",
                )
            )
        if scenario.ss_claim_early_reinvest:
            trace.append(
                TraceEntry(
                    step="ss_claim_early_reinvest",
                    description="Plan setting: everyone with a PIA claims at 62y0m (the saved "
                    "claim "
                    "ages are kept); the benefit, net of the tax it causes, is invested in the "
                    "brokerage account and spending comes from the other accounts. Earnings test "
                    "applied; benefits it withholds are lost (no recalculation at FRA)",
                )
            )
        person_years: dict[str, PersonYear] = {}
        ss_withheld = ZERO
        # Form 2555: the FEIE boxes of the timeline segment in force, for years abroad.
        here = scenario.location_for(year) if scenario.segment_index(year) is not None else None
        abroad = here if here is not None and not here.us_resident else None
        feie_notes: list[str] = []
        wages_total = ZERO
        survivor_benefit = ZERO
        for owner, p in people.items():
            if owner not in alive:
                continue
            growth = p.wage_growth if p.wage_growth is not None else a.inflation
            wage_index = _index(growth, years_in) if p.wage_growth is not None else infl(years_in)
            wages = cents(p.wages * wage_index * fractions[owner])
            wages_total += wages
            ss = ZERO
            held = ZERO
            if p.social_security is not None:
                plan = p.social_security
                b = benefit_for_year(
                    owner,
                    year,
                    scenario.start_year,
                    a.inflation,
                    birth_date=p.birth_date,
                    pia_monthly=plan.pia_monthly,
                    claim_years=plan.claim_age_years,
                    claim_months=plan.claim_age_months,
                    current_monthly_benefit=plan.current_monthly_benefit,
                    rules=rules,
                    index=infl(years_in) if infl.stochastic else None,
                )
                ss = b.annual
                trace.append(b.trace)
                if scenario.ss_claim_early_reinvest:
                    et = earnings_test(
                        owner,
                        year,
                        birth_date=p.birth_date,
                        wages=wages,
                        monthly=b.monthly,
                        months=b.months,
                        rules=rules,
                    )
                    held = et.withheld
                    trace.append(et.trace)
            pension = pension_for(p, years_in, year)
            if owner == survivor:
                dead = people[deceased[0]]
                dss = dead.social_security
                if dss is not None:
                    has_own = p.social_security is not None
                    sb = survivor_benefit_for_year(
                        owner,
                        year,
                        scenario.start_year,
                        a.inflation,
                        birth_date=p.birth_date,
                        death_year=deaths[deceased[0]],
                        deceased_birth_date=dead.birth_date,
                        deceased_pia_monthly=dss.pia_monthly,
                        deceased_claim_years=dss.claim_age_years,
                        deceased_claim_months=dss.claim_age_months,
                        deceased_current_monthly_benefit=dss.current_monthly_benefit,
                        own_monthly=b.monthly if has_own else ZERO,
                        own_months=b.months if has_own else 0,
                        rules=rules,
                        index=infl(years_in) if infl.stochastic else None,
                    )
                    survivor_benefit = sb.annual - ss
                    ss = sb.annual
                    trace.append(sb.trace)
                share = estate.pension_survivor_share
                dead_pension = pension_for(dead, years_in, year)
                if share and dead_pension:
                    pension += cents(dead_pension * share)
            if ss and ss_start[owner] is None:
                ss_start[owner] = year
            if scenario.ss_claim_early_reinvest:
                # Earnings test: what is withheld is not paid (not income, not reinvested). A
                # survivor's own-benefit withholding comes off the benefit they receive.
                held = min(held, ss)
                ss_withheld += held
                ss -= held
            if wages:
                trace.append(
                    TraceEntry(
                        step=f"wages_{owner}",
                        description=f"{owner}: start-year wages x growth index x share of the "
                        "year worked",
                        lines={
                            "start_year_wages": p.wages,
                            "growth": growth,
                            "share_worked": fractions[owner],
                            "wages": wages,
                        },
                    )
                )
            if p.death_year is None and year > p.birth_date.year + p.life_expectancy:
                trace.append(
                    TraceEntry(
                        step=f"life_expectancy_{owner}",
                        description=f"{owner} is past the life-expectancy age; with no death "
                        "year entered, both people stay in the household to the end",
                    )
                )
            fp = (
                feie_person_year(
                    scenario,
                    owner,
                    year,
                    abroad,
                    rules,
                    index=infl(years_in),
                    usd_per_unit=fx.usd_per_unit(year, abroad.currency),
                )
                if abroad is not None
                else None
            )
            if fp is not None:
                trace.append(fp.trace)
                feie_notes.extend(fp.notes)
            elif abroad is not None:
                revoked = election_notes(scenario, owner, year)
                if revoked:
                    trace.append(
                        TraceEntry(step=f"feie_election_{owner}", description="; ".join(revoked))
                    )
            person_years[owner] = PersonYear(
                birth_date=p.birth_date,
                wages=wages,
                prior_year_fica_wages=prior_wages[owner],
                social_security_benefits=ss,
                pension=pension,
                qcd_giving=qcd_giving.get(owner, ZERO),
                form_2555=fp.facts if fp is not None else None,
                foreign_wage_share=fp.wage_share if fp is not None else Decimal(1),
            )
            prior_wages[owner] = wages

        spend_index = infl(years_in) if scenario.spending.indexed else Decimal(1)
        health_index = (
            spend_index
            if health_infl is None
            else (health_infl(years_in) if scenario.spending.indexed else Decimal(1))
        )
        base_spend = cents(scenario.spending.annual * spend_index)
        if deceased and estate.survivor_spending_share != 1:
            base_spend = cents(base_spend * estate.survivor_spending_share)
        spending_rule = "fixed"
        decision = None
        if policy is not None and year >= policy.start_year:
            start_total = sum((x.total for x in accounts), ZERO)
            stock_value = sum(
                (
                    x.total
                    * (
                        account_returns.by_account.get(year, {}).get(x.id) or mixes.get(x.id, {})
                    ).get("stocks", ZERO)
                    for x in accounts
                ),
                ZERO,
            )
            decision = policy.decide(
                SpendYear(
                    year=year,
                    portfolio=start_total,
                    index=infl(years_in),
                    inflation_last_year=infl.rate(year - 1) if years_in else a.inflation,
                    prior_return=prior_return,
                    prior_stock_return=path.returns(year - 1)["stocks"] if years_in else None,
                    returns=path.returns(year),
                    guaranteed=sum(
                        (py.social_security_benefits + py.pension for py in person_years.values()),
                        ZERO,
                    ),
                    youngest_age=min(year - people[o].birth_date.year for o in alive),
                    stock_share=stock_value / start_total if start_total > 0 else ZERO,
                    years_left=horizon - year + 1,
                    survivor_share=estate.survivor_spending_share if deceased else Decimal(1),
                    rules=rules,
                )
            )
            base_spend = decision.spending
            spending_rule = decision.rule
            trace.append(decision.trace)
            if decision.mix is not None:
                account_returns.overrides[year] = decision.mix
        one_off = sum(
            (
                (o.amount * infl(year - scenario.start_year)).quantize(Decimal("0.01"))
                if o.todays_dollars
                else o.amount
                for o in scenario.spending.one_off
                if o.year == year
            ),
            ZERO,
        )
        inheritance_paid = survivor_costs.get(year, ZERO)
        person_health = tuple(
            _person_health(scenario, o, p, year, fractions[o] > 0, infl)
            for o, p in people.items()
            if o in alive
        )
        health_in = _health_costs(
            scenario,
            people,
            alive,
            fractions,
            person_health,
            year,
            health_index,
            separate_rate=health_infl is not None,
        )
        medical = health_in.out_of_pocket
        entered_premiums = health_in.employer + health_in.extra
        spending = base_spend + one_off + inheritance_paid + medical + entered_premiums
        # Only when entered, so plans without medical expenses keep their exact trace.
        medical_line = {"medical_expenses": medical} if medical else {}
        medical_line |= {"entered_health_premiums": entered_premiums} if entered_premiums else {}
        trace.extend(health_in.trace)
        trace.append(
            TraceEntry(
                step="spending",
                description=(
                    "Spending need: start-year amount x inflation index (x the survivor "
                    "share after a death), plus one-off items and inheritance tax the survivor "
                    "owes on the first death"
                    if decision is None
                    else "Spending need: the spending strategy's amount, plus one-off items and "
                    "inheritance tax the survivor owes on the first death"
                ),
                lines={
                    "start_year_spending": scenario.spending.annual,
                    "index": spend_index,
                    "survivor_share": estate.survivor_spending_share if deceased else Decimal(1),
                    "indexed_spending": base_spend,
                    "one_off": one_off,
                    "inheritance_tax": inheritance_paid,
                    "spending": spending,
                }
                | medical_line
                if decision is None
                else {
                    "strategy_spending": base_spend,
                    "one_off": one_off,
                    "inheritance_tax": inheritance_paid,
                    "spending": spending,
                }
                | medical_line,
            )
        )
        profile = scenario.location_for(year)
        in_timeline = any(s.start_year <= year for s in scenario.location_timeline)
        living_adjust = ZERO
        if in_timeline and profile is not None:
            lc = profile.living_cost
            rate = fx.usd_per_unit(year, profile.currency)
            # A spending strategy sets the budget itself: the multiplier applies to the
            # plan's fixed spending only; extra yearly costs apply to every strategy.
            living = (cents(base_spend * lc.multiplier) - base_spend) if decision is None else ZERO
            extra = cents(lc.extra_annual * infl(years_in) * rate)
            spending += living + extra
            living_adjust = living + extra
            if living or extra:
                trace.append(
                    TraceEntry(
                        step="living_cost",
                        description=f"Living costs at {profile.name or profile.id}: baseline x "
                        "multiplier, plus extra yearly costs (local currency, indexed, at FX)",
                        lines={
                            "multiplier": lc.multiplier,
                            "baseline_change": living,
                            "extra": extra,
                            "usd_per_unit": rate,
                            "spending": spending,
                        },
                    )
                )
        my = mortgage_years.get(year)
        housing = ZERO
        escrow_lines = (ZERO, ZERO)
        withdrawals_for_payoff: tuple[WithdrawalRequest, ...] = ()
        m = scenario.mortgage
        if m is not None:
            escrow = cents(m.escrow_annual * (infl(years_in) if m.escrow_indexed else 1))
            housing = escrow + (my.payments + my.payoff if my is not None else ZERO)
            escrow_lines = (
                escrow,
                cents(m.escrow_property_tax * (infl(years_in) if m.escrow_indexed else 1)),
            )
            spending += housing
            if my is not None and my.payoff and m.payoff_account_id:
                withdrawals_for_payoff = (
                    WithdrawalRequest(
                        account_id=m.payoff_account_id, amount=my.payoff, reason="mortgage payoff"
                    ),
                )
            loan_over = my is None or (
                my.start_balance == 0 and my.payments == 0 and my.payoff == 0
            )
            if loan_over and escrow:
                # Paid off: payments end, but the owner still pays the property tax and
                # insurance that went through escrow. They are ownership costs now.
                own_tax = cents(m.escrow_property_tax * (infl(years_in) if m.escrow_indexed else 1))
                trace.append(
                    TraceEntry(
                        step="ownership_costs",
                        description="The mortgage is paid off: no more payments, but property "
                        "tax and homeowners insurance (the former escrow) are still paid and "
                        "added to spending as ownership costs",
                        lines={
                            "property_tax": own_tax,
                            "insurance": escrow - own_tax,
                            "housing_cost": housing,
                        },
                    )
                )
            elif not loan_over:
                assert my is not None
                trace.append(
                    TraceEntry(
                        step="mortgage",
                        description=f"Mortgage ({m.policy}): monthly amortization at "
                        f"{m.annual_rate} a year; payments, escrow and any payoff are added to "
                        "spending",
                        lines={
                            "start_balance": my.start_balance,
                            "interest": my.interest,
                            "principal": my.principal,
                            "extra_principal": my.extra_principal,
                            "payoff": my.payoff,
                            "end_balance": my.end_balance,
                            "escrow": escrow,
                            "housing_cost": housing,
                        },
                    )
                )
        itemized: ItemizedFacts | None = None
        if m is not None or in_timeline:
            # The escrow's property tax is the home's bill while the home is owned: deductible
            # when the home is in the US, wherever the household lives. Without a home, and from
            # its sale year on (sale behaviour unchanged), as before: in US years only.
            us_here = (
                _home_is_us(scenario)
                if _home_owned(scenario, year)
                else profile is None or profile.us_resident
            )
            escrow_tax = (
                cents(m.escrow_property_tax * (infl(years_in) if m.escrow_indexed else 1))
                if m is not None and us_here
                else ZERO
            )
            interest = my.interest if m is not None and my is not None and m.deductible else ZERO
            itemized = ItemizedFacts(
                mortgage_interest=interest,
                mortgage_average_balance=my.average_balance if my is not None else ZERO,
                salt_taxes=escrow_tax + prior_us_salt,
            )

        contributions = tuple(
            c
            for c in (
                _contribution(
                    plans[acct.id], acct, year, scenario, fractions.get(acct.owner, ZERO), infl
                )
                for acct in accounts
                # not a Roth IRA added for conversions, nor an account inherited from a spouse
                if acct.id in plans and plans[acct.id].account.owner == acct.owner
            )
            if c is not None
        )
        if survivor is not None:
            household = Household(filing_status=status, taxpayer=person_years[survivor])
        else:
            household = Household(
                filing_status=scenario.filing_status,
                taxpayer=person_years["taxpayer"],
                spouse=person_years.get("spouse"),
            )
        start = list(accounts)
        working: dict[str, bool] = {o: fractions[o] > 0 for o in people}
        on_medicare = any(h.medicare_months for h in person_health)
        lookback = rules.irmaa.magi_lookback_years.value
        if lookback is None:
            if on_medicare:
                check_runnable(rules, [Feature.IRMAA])  # raises: the lookback is unverified
            lookback = 0
        lookback_year = year - lookback if on_medicare else None
        lookback_magi: Decimal | None = None
        source: MagiSource = "missing"
        if lookback_year is not None:
            if lookback_year in irmaa_magi:
                lookback_magi, source = irmaa_magi[lookback_year], "projection"
            elif lookback_year in health.prior_magi:
                lookback_magi, source = health.prior_magi[lookback_year], "prior_input"
        # This year's MAGI sets the premiums `lookback` years on: headroom against those tiers.
        headroom_rules = (
            book.for_year(year + lookback)
            if lookback
            and any(
                medicare_start(p.birth_date)[0] <= year + lookback and alive_in(o, year + lookback)
                for o, p in people.items()
            )
            else None
        )
        reinvest_to = SS_REINVEST_ID if scenario.ss_claim_early_reinvest else None
        treaty_ss = False
        if in_timeline and profile is not None:
            lt = profile.local_tax
            treaty_ss = lt is not None and not lt.income["social_security"].us_taxes

        hook_args = (
            scenario,
            year,
            years_in,
            infl,
            fx,
            profile,
            in_timeline,
            accounts,
            alive,
            ss_start,
        )
        hook = _year_hook(*hook_args, person_years)
        # Reinvested Social Security: the local tax the benefit causes needs the hook without it.
        hook_without_ss = (
            _year_hook(
                *hook_args,
                {
                    o: py.model_copy(update={"social_security_benefits": ZERO})
                    for o, py in person_years.items()
                },
            )
            if reinvest_to is not None
            and any(py.social_security_benefits for py in person_years.values())
            else None
        )
        conversion = year_conversion(
            scenario,
            year,
            rules,
            book.for_year,
            accounts,
            rmd_years or {},
            headroom_rules,
            status=status,
            alive=set(alive),
        )
        if survivor == "spouse":  # the step's one person is "taxpayer" (`_owners_for_step`)
            if conversion is not None and "spouse" in conversion.target_ids:
                target = {"taxpayer": conversion.target_ids["spouse"]}
                conversion = conversion.model_copy(update={"target_ids": target})
            if "spouse" in qcd_giving:
                qcd_giving = {"taxpayer": qcd_giving["spouse"]}
        property_sales = _property_sales(
            scenario, year, years_in, infl, rules, status, accounts, rental_depreciation
        )
        prior_magi = irmaa_magi.get(year - 1, health.prior_magi.get(year - 1))
        rental, passive, rental_trace = _rental_year(
            scenario,
            year,
            years_in,
            infl,
            rules,
            status,
            prior_magi
            if prior_magi is not None
            else wages_total + sum((py.pension for py in person_years.values()), ZERO),
            rental_suspended,
            rental_depreciation,
        )
        trace.extend(rental_trace)
        if passive is not None:
            rental_suspended = passive.suspended_end
        for line in rental:
            rental_depreciation[line.id] = (
                rental_depreciation.get(line.id, ZERO) + line.depreciation
            )
        year_input = YearInput(
            year=year,
            household=household,
            accounts=tuple(_owners_for_step(accounts, survivor)),
            spending=spending,
            medical_expenses=medical,
            hsa_medical_caps=_hsa_medical_caps(
                plans, accounts, year, fractions, medical, health_index
            ),
            contributions=contributions,
            property_sales=property_sales,
            rental_taxable_income=passive.taxable_income if passive is not None else ZERO,
            rental_cash=sum((x.cash for x in rental), ZERO),
            strategy_withdrawals=withdrawals_for_payoff,
            itemized=itemized,
            treaty_exempt_social_security=treaty_ss,
            charge_health_premiums=not (
                in_timeline
                and profile is not None
                and profile.health.kind in ("percent_of_income", "fixed_annual", "premium_by_age")
            ),
            health=HealthYear(
                household_size=max(household_size - len(deceased), 1),
                location=profile,
                people=person_health,
                aca_subsidy_cliff=scenario.law.aca_subsidy_cliff,
                aca_target_fpl_pct=cap[0] if cap is not None else None,
                aca_target_buffer=Decimal(cap[1]) if cap is not None else ZERO,
                irmaa_lookback_year=lookback_year,
                irmaa_lookback_magi=lookback_magi,
                irmaa_magi_source=source,
                near_cliff_margin=health.near_cliff_margin,
            ),
            conversion=conversion,
            harvest_gains=strategy.ltcg_harvest,
            surplus_account_id=surplus_target
            if any(x.id == surplus_target for x in accounts)
            else None,
            spend_leftover=any(working.values()),
            qcd_in_spending=bool(qcd_giving),
            reinvest_social_security=reinvest_to is not None,
            reinvest_account_id=reinvest_to,
            ss_earnings_test_withheld=ss_withheld,
        )
        year_args = (
            rules,
            account_returns,
            year_policy(
                strategy, rules, scenario, status, profile.id if profile is not None else None
            ),
        )
        result = step_year(
            year_input,
            *year_args,
            irmaa_headroom_rules=headroom_rules,
            local=hook,
            local_without_ss=hook_without_ss,
        )
        medical_paid = medical
        if scenario.law.aca_cost_sharing and medical:
            # Out-of-pocket depends on the tier the year's MAGI lands in, and paying less changes
            # the withdrawals and so the MAGI: re-run until the tier settles (at most once per
            # tier, since less spending can only lower MAGI).
            used = Decimal(1)
            for _ in range(5):
                aca = result.cliffs.aca if result.cliffs is not None else None
                if result.cliffs is None or aca is None:
                    break
                share = csr_patient_share(rules, result.cliffs.magi["aca"], aca.poverty_line)
                if share == used:
                    break
                used = share
                paid = cents(medical * share)
                medical_paid = paid
                result = step_year(
                    year_input.model_copy(
                        update={"spending": spending - medical + paid, "medical_expenses": paid}
                    ),
                    *year_args,
                    irmaa_headroom_rules=headroom_rules,
                    local=hook,
                    local_without_ss=hook_without_ss,
                )
            if used != 1:
                trace.append(
                    TraceEntry(
                        step="csr_cost_sharing",
                        description="ACA cost-sharing reduction: on a marketplace plan the patient "
                        "pays the tier's share of medical spending (1 - silver actuarial value) "
                        "instead of all of it; a first-order approximation, not a claims model",
                        rules={"aca.cost_sharing_patient_share": show(used)},
                        lines={
                            "medical_full": medical,
                            "patient_share": used,
                            "medical_patient": cents(medical * used),
                        },
                    )
                )
        assert result.cliffs is not None
        irmaa_magi[year] = result.cliffs.magi["irmaa"]
        if result.feie is not None and feie_notes:
            notes = [*result.feie.notes, *feie_notes]
            result = result.model_copy(
                update={"feie": result.feie.model_copy(update={"notes": notes})}
            )
        rows.append(
            _row(
                scenario,
                year,
                rules,
                result,
                start,
                working,
                wages_total,
                trace,
                profile if in_timeline else None,
                my,
                housing,
                escrow_lines,
                status,
                deceased,
                survivor_benefit,
                inheritance_paid,
                deflator=infl(years_in),
                base_spending=base_spend,
                spending_rule=spending_rule,
                health_in=health_in,
                out_of_pocket=medical_paid,
                one_off=one_off,
                living_spending=base_spend + living_adjust,
            )
        )
        start_total = sum((x.total for x in start), ZERO)
        prior_return = (
            (rows[-1].growth / start_total).quantize(Decimal("0.000001"))
            if start_total > 0
            else None
        )
        accounts = _owners_back(result.accounts, survivor)
        # A death this year with a spouse living on: the decedent's accounts pass by designation
        # (to the spouse, or out of the household to other heirs) at the end of the year.
        for o in alive:
            others = [x for x in alive if x != o]
            if deaths.get(o) != year or year >= horizon or not others:
                continue
            surv = others[0]
            event, to_spouse = death_event(
                replace_ctx(estate_ctx, accounts, account_returns, year),
                year=year,
                decedents=(o,),
                survivor=surv,
                accounts=accounts,
                home_value=cents(_home_value(scenario, year, years_in + 1, infl) / 2),
                debts=cents((my.end_balance if my is not None else ZERO) / 2),
                profile=profile,
                usd_per_unit=_fx_rate(fx, year, profile),
                dsue=ZERO,
                properties=_estate_properties(scenario, year, years_in + 1, infl, half=True),
            )
            events.append(event)
            if estate.portability and o in event.estate_taxes:
                dsue = event.estate_taxes[o].unused_exclusion
            if event.inheritance_tax_to_spouse:
                survivor_costs[year + 1] = event.inheritance_tax_to_spouse
            inherited = estate.spouse_election == "inherited_ira"
            passing = {x.id: x for x in to_spouse}
            accounts = [
                _to_survivor(passing[x.id], surv, people[o].birth_date, year, inherited)
                if x.owner == o
                else x
                for x in accounts
                if x.owner != o or x.id in passing
            ]
        # Cash basis: state income and home property taxes paid in a US-resident year are
        # deducted (SALT) the next year.
        loc = result.local
        prior_us_salt = _prior_us_salt(scenario, loc)

    last = rows[-1]
    # The final estate: everyone still living is treated as dying at the end of the last year.
    final_year = last.year
    final_profile = scenario.location_for(final_year)
    final_event, _ = death_event(
        replace_ctx(estate_ctx, accounts, account_returns, final_year),
        year=final_year,
        decedents=tuple(o for o in people if alive_in(o, final_year)),
        survivor=None,
        accounts=accounts,
        home_value=_home_value(scenario, final_year, final_year - scenario.start_year + 1, infl),
        debts=last.mortgage.end_balance if last.mortgage is not None else ZERO,
        profile=final_profile,
        usd_per_unit=_fx_rate(fx, final_year, final_profile),
        dsue=dsue,
        properties=_estate_properties(
            scenario, final_year, final_year - scenario.start_year + 1, infl
        ),
    )
    events.append(final_event)
    inheritance = summarize(events, estate, last.deflator)
    heirs_known = inheritance is not None and not inheritance.blocked
    first_rmd = next((r.year for r in rows if r.rmd_required > 0), None)
    lifetime_tax = sum((r.federal_tax for r in rows), ZERO)
    lifetime_cliff = sum((r.cliffs.cliff_cost for r in rows), ZERO)
    irmaa_total = sum((r.cliffs.irmaa_surcharge for r in rows), ZERO)
    aca_credit = sum((r.cliffs.aca_credit for r in rows), ZERO)
    pretax_left = sum(
        (
            (a.balance if isinstance(a, TraditionalIra) else a.pre_tax)
            for a in accounts
            if isinstance(a, (TraditionalIra, EmployerPlan))
        ),
        ZERO,
    )
    terminal = cents(pretax_left * strategy.terminal_tax_rate)
    local_tax = sum((r.local_tax for r in rows), ZERO)
    credit = sum((r.foreign_tax_credit for r in rows), ZERO)
    local_net = sum((r.local.net_cost for r in rows if r.local is not None), ZERO)
    mortgage_left = last.mortgage.end_balance if last.mortgage is not None else ZERO
    budgets = [(r.budget, r.deflator) for r in rows if r.budget is not None]
    summary = ProjectionSummary(
        years=len(rows),
        lifetime_federal_tax=lifetime_tax,
        lifetime_additional_tax=sum((r.additional_tax for r in rows), ZERO),
        lifetime_leftover_spent=sum((r.leftover_spent for r in rows), ZERO),
        lifetime_surplus_spent=sum((r.surplus_spent for r in rows), ZERO),
        lifetime_reinvested=sum((r.reinvested for r in rows), ZERO),
        shortfall_years=tuple(r.year for r in rows if r.shortfall_flag),
        first_rmd_year=first_rmd,
        social_security_start=ss_start,
        ending_balance=last.end_total,
        ending_balance_real=cents(last.end_total / last.deflator),
        lifetime_aca_credit=sum((r.cliffs.aca_credit for r in rows), ZERO),
        lifetime_aca_cliff_loss=sum((r.cliffs.aca_cliff_loss for r in rows), ZERO),
        lifetime_irmaa_surcharge=sum((r.cliffs.irmaa_surcharge for r in rows), ZERO),
        lifetime_cliff_costs=lifetime_cliff,
        near_cliff_years=tuple(r.year for r in rows if r.cliffs.near),
        over_aca_cliff_years=tuple(
            r.year for r in rows if r.cliffs.aca is not None and r.cliffs.aca.status == "over_cliff"
        ),
        over_aca_target_years=tuple(
            r.year
            for r in rows
            if any(h.cliff == "aca_target" and h.over_by is not None for h in r.cliffs.headroom)
        ),
        medicaid_years=tuple(r.year for r in rows if r.cliffs.medicaid_eligible),
        irmaa_years=tuple(r.year for r in rows if r.cliffs.irmaa_surcharge > 0),
        irmaa_missing_lookback_years=tuple(
            r.year
            for r in rows
            if r.cliffs.irmaa is not None and r.cliffs.irmaa.magi_source == "missing"
        ),
        strategy=describe(strategy),
        lifetime_conversions=sum((r.conversions for r in rows), ZERO),
        lifetime_harvested_gains=sum((r.harvested_gains for r in rows), ZERO),
        lifetime_qcds=sum((r.qcds for r in rows), ZERO),
        lifetime_tax_and_cliff_cost=lifetime_tax + lifetime_cliff,
        ending_pretax_balance=pretax_left,
        after_tax_ending_balance=last.end_total - terminal - mortgage_left,
        score=lifetime_tax + irmaa_total - aca_credit + terminal + local_net,
        lifetime_local_tax=local_tax,
        lifetime_foreign_tax_credit=credit,
        lifetime_us_tax=lifetime_tax - credit,
        lifetime_us_and_local_tax=lifetime_tax - credit + local_tax,
        lifetime_asset_tax=sum((r.asset_tax for r in rows), ZERO),
        lifetime_local_health_cost=sum((r.local_health_cost for r in rows), ZERO),
        lifetime_mortgage_interest=sum(
            (r.mortgage.interest for r in rows if r.mortgage is not None), ZERO
        ),
        lifetime_housing_cost=sum((r.housing_cost for r in rows), ZERO),
        mortgage_paid_off_year=next(
            (r.year for r in rows if r.mortgage is not None and r.mortgage.end_balance == 0),
            None,
        ),
        mortgage_end_balance=mortgage_left,
        locations_used=tuple(dict.fromkeys(r.location_id for r in rows if r.location_id)),
        deaths={o: deaths.get(o, final_year) for o in people},
        gross_estate=inheritance.gross_estate if inheritance is not None else None,
        net_to_heirs=inheritance.net_to_heirs if heirs_known and inheritance else None,
        net_to_heirs_real=inheritance.net_to_heirs_real if heirs_known and inheritance else None,
        tax_on_heirs=inheritance.tax_on_heirs if heirs_known and inheritance else None,
        lifetime_feie_exclusion=sum((r.feie.excluded for r in rows if r.feie is not None), ZERO),
        lifetime_health_premiums=sum((r.health_premiums.total for r in rows), ZERO),
        lifetime_premiums_by_kind={
            k: sum((getattr(r.health_premiums, k) for r in rows), ZERO)
            for k in (
                "aca_net",
                "medicare_part_b",
                "irmaa",
                "employer",
                "extra",
            )
        },
        lifetime_out_of_pocket=sum((r.out_of_pocket for r in rows), ZERO),
        lifetime_budget=sum_budgets(budgets, real=False),
        lifetime_budget_real=sum_budgets(budgets, real=True),
        feie_years=tuple(r.year for r in rows if r.feie is not None),
    )
    return ProjectionResult(
        scenario_name=scenario.name,
        start_year=scenario.start_year,
        end_year=scenario.horizon_end,
        return_path=path.label,
        inflation=a.inflation,
        rows=tuple(rows),
        summary=summary,
        account_info={
            x.id: AccountInfo(
                name=x.name,
                owner=x.owner,
                kind=x.kind,
                employer=x.employer if isinstance(x, EmployerPlan) else "",
            )
            for x in start_accounts
        },
        rmd_outlook=rmd_outlook(
            rows,
            start_accounts,
            rmd_years,
            {o: p.birth_date for o, p in people.items()},
            rules_used,
        ),
        tax_outlook=tax_outlook(rows),
        inheritance=inheritance,
    )


def replace_ctx(
    ctx: EstateContext, accounts: Sequence[Account], returns: MixReturns, year: int
) -> EstateContext:
    """The estate context with each account's return in `year` (growth and discount rate)."""
    rates = {x.id: returns.rate(year, x) for x in accounts}
    return EstateContext(
        estate=ctx.estate,
        births=ctx.births,
        names=ctx.names,
        rates=rates,
        rules_for=ctx.rules_for,
        inflation=ctx.inflation,
        start_year=ctx.start_year,
    )


def _fx_rate(fx: FxPath, year: int, profile: LocationProfile | None) -> Decimal:
    if profile is None or profile.currency == "USD" or profile.inheritance is None:
        return Decimal(1)
    return fx.usd_per_unit(year, profile.currency)


def real(amount: Decimal, row: YearRow) -> Decimal:
    """`amount` from `row` in start-year dollars."""
    return cents(amount / row.deflator)


__all__ = ["RuleBook", "project", "project_fixed", "real", "rmd_subject_balance"]
