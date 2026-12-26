"""One household-year: income -> required flows -> spending need -> strategy actions -> tax ->
cliffs -> end balances (CLAUDE.md year order).

1. Income: wages, Social Security and pensions as given; contributions are applied (limits from
   the rules) and paid from pay or savings.
2. Required flows, from the prior December 31 balances: 72(t) SEPP payments, QCDs (they count
   toward the owner's IRA RMD), then RMDs (IRAs aggregated per owner, each plan alone). HSAs pay
   the year's qualified medical expenses.
3. Spending need: spending plus the year's federal tax, less the cash the above provides.
4. Strategy actions: withdrawals the caller names; a Roth conversion (`ConversionSpec`: a fixed
   amount, or the largest whole-dollar amount keeping a `Ceiling` metric at or under its limit,
   found by re-running steps 4-5 for each trial amount, so the withdrawals that pay the
   conversion's tax count too); then the withdrawal policy (default: baseline order) raises
   whatever is still needed. A bracket-fill policy gets `pretax_room`, the pre-tax dollars that
   bring ordinary taxable income to its ceiling (and, with `fill_beyond_need` in a year without
   RMDs, draws all of it). With `harvest_gains`, long-term gains are realized last, up to the top
   of the 0% bracket while tax, ACA credit, Medicaid status and IRMAA tier stay the same.
5. Tax: the year's federal tax (Form 1040 + Form 5329 additional tax) on wages, distributions by
   tax source, interest, dividends and gains. Because tax is part of the need, steps 4-5 repeat
   until the withdrawals cover spending plus the tax they cause (gross-up), or the policy runs
   out of money (shortfall).
6. Cliffs (when `health` is given): ACA premium tax credit, Medicaid status and IRMAA, each on
   its own MAGI from the final tax computation (`planner_engine.cliffs`). The computed health
   premiums (ACA premium less credit, Medicare Part B, IRMAA) are charged to the cash need inside
   the gross-up of steps 4-5, since withdrawals move MAGI and MAGI moves the credit.
7. End balances: each account grows at the `AccountReturns` rate for the year on its balance after
   the flows; surplus cash is deposited at year end (no growth that year).

All distributions in the year are dated `distribution_date` (default January 1, the conservative
choice for the 59½ / 70½ tests in the year those ages are reached). Pure: no I/O.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.ages import has_reached, tax_age_end_of_year
from planner_engine.accounts.contributions import (
    ContributionInput,
    ContributionRecord,
    Contributor,
    apply_contributions,
)
from planner_engine.accounts.growth import GrowthRecord, grow
from planner_engine.accounts.models import (
    RETIREMENT_KINDS,
    Account,
    CashAccount,
    EmployerPlan,
    Hsa,
    OwnerId,
    PlanSource,
    RothIra,
    TaxableAccount,
    TraditionalIra,
    is_ss_reinvest,
)
from planner_engine.accounts.money import (
    ZERO,
    Cents,
    SignedCents,
    cents,
    cents_up,
    split_pro_rata,
)
from planner_engine.accounts.rmd import RmdGroup, RmdRequirement, rmd_groups, rmd_requirements
from planner_engine.accounts.sepp import (
    SeppPayment,
    SeppPlan,
    SeppYearOutcome,
    sepp_payment,
    settle_sepp_year,
)
from planner_engine.accounts.withdrawals import (
    DrawContext,
    Purpose,
    WithdrawalRecord,
    available,
    deposit_conversion,
    early_exception,
    penalty_free_available,
    withdraw,
)
from planner_engine.cliffs.common import poverty_line
from planner_engine.cliffs.premiums import HealthCharge, health_charge
from planner_engine.cliffs.year import CliffYear, HealthYear, evaluate_cliffs
from planner_engine.locations.tax import LocalYearResult
from planner_engine.markets.returns import AccountReturns
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.strategies.ceilings import (
    Ceiling,
    largest_ok,
    largest_within,
    ltcg_zero_ceiling,
    metric_value,
)
from planner_engine.strategies.withdrawal_order import (
    BaselineOrder,
    MagiCapFill,
    MagiSourcesOnly,
    PolicyContext,
    PreTaxOnly,
    WithdrawalPolicy,
    WithdrawalRequest,
)
from planner_engine.tax.capital_gains import net_capital_gains
from planner_engine.tax.common import Frozen, TraceEntry, show, whole_dollars
from planner_engine.tax.federal import TaxResult, compute_federal_tax
from planner_engine.tax.feie import Form2555Input, Form2555Result, feie_stacked_tax, form_2555
from planner_engine.tax.inputs import Person, TaxInput
from planner_engine.tax.itemized import ItemizedFacts, ItemizedResult, itemized_deductions

# Local tax and costs of the year at its location, from the federal return and the withdrawals
# (built by the projection for the location profile in force).
LocalHook = Callable[
    [TaxInput, TaxResult, Sequence[WithdrawalRecord], Sequence[GrowthRecord]], LocalYearResult
]

MAX_GROSS_UP_ROUNDS = 100
SEPP_EXCEPTION_PREFIX = "substantially equal periodic payments"


class PersonYear(Frozen):
    birth_date: date
    blind: bool = False
    has_valid_ssn: bool = True
    wages: Cents = ZERO  # gross pay (before plan deferrals)
    prior_year_fica_wages: Cents | None = None  # for the Roth catch-up rule
    social_security_benefits: Cents = ZERO
    pension: Cents = ZERO  # taxable pensions and annuities
    qcd_giving: Cents = ZERO  # giving to make as QCDs from this person's IRAs
    # Form 2555 facts when this person claims the foreign earned income exclusion (foreign wages
    # are filled in by the step: W-2 wages after pre-tax deferrals x `foreign_wage_share`).
    form_2555: Form2555Input | None = None
    foreign_wage_share: Annotated[Decimal, Field(ge=0, le=1)] = Decimal(1)


class Household(Frozen):
    filing_status: FilingStatus
    taxpayer: PersonYear
    spouse: PersonYear | None = None  # the spouse's facts on a joint return
    mfs_lived_with_spouse: bool = False

    @property
    def people(self) -> dict[str, PersonYear]:
        out = {"taxpayer": self.taxpayer}
        if self.spouse is not None:
            out["spouse"] = self.spouse
        return out


class PropertySaleInput(Frozen):
    """A property or home sold this year (figured by `projection.property_sale`). The sale price
    less selling costs is cash that is NOT available to this year's spending: like reinvested
    Social Security it is taxed (`taxable_gain` is long-term capital gain through the year's whole
    federal and local computation) and what is left after the tax it causes is deposited in
    `account_id` at year end with basis equal to the amount. With no `account_id` the proceeds
    (after that tax) are spendable cash this year; `reinvest_pct` of them go to `account_id`."""

    id: str
    label: str
    account_id: str | None = None  # a cash or taxable account; None: the proceeds are spent
    reinvest_pct: Annotated[Decimal, Field(ge=0, le=1)] = Decimal(1)
    price: Cents
    selling_costs: Cents
    basis: Cents
    exclusion: Cents = ZERO  # IRC 121, already taken off `taxable_gain`
    depreciation_taken: Cents = ZERO  # rental depreciation, lowers the basis for the gain
    gain: SignedCents  # price - selling costs - (basis - depreciation) (negative: a loss)
    recapture: Cents = ZERO  # part of the gain up to the depreciation, taxed as ordinary income
    taxable_gain: Cents  # long-term gain after the exclusion and the recapture, never negative
    notes: tuple[str, ...] = ()


ONE = Decimal(1)


def _reinvest_pct(sale: PropertySaleInput) -> Decimal:
    """The share of the sale's net proceeds that is deposited (0 with no target account)."""
    return sale.reinvest_pct if sale.account_id is not None else ZERO


def _sale_tax_shares(sales: Sequence[PropertySaleInput], caused: Decimal) -> dict[str, Decimal]:
    """The tax the sales' gains cause, split over the sales by taxable gain (+ recapture)."""
    total = _sum([x.taxable_gain + x.recapture for x in sales])
    return {
        x.id: cents(caused * (x.taxable_gain + x.recapture) / total)
        if total > 0 and x.taxable_gain + x.recapture > 0
        else ZERO
        for x in sales
    }


class YearInput(Frozen):
    year: int
    household: Household
    accounts: tuple[Account, ...]  # balances at the prior December 31
    spending: Cents = ZERO  # cash need for the year, including medical expenses
    medical_expenses: Cents = ZERO  # part of spending; HSAs pay it first
    # Most an HSA pays toward `medical_expenses` this year (account id -> dollars); an id not
    # listed is uncapped. The rest is paid from income and regular funding (it is in `spending`).
    hsa_medical_caps: dict[str, Cents] = Field(default_factory=dict)
    contributions: tuple[ContributionInput, ...] = ()
    sepp_plans: tuple[SeppPlan, ...] = ()
    strategy_withdrawals: tuple[WithdrawalRequest, ...] = ()
    distribution_date: date | None = None
    # Explicit reinvestment of a non-working year's surplus (a cash or taxable account). None: the
    # surplus is SPENT (reported as `surplus_spent`), never silently deposited.
    surplus_account_id: str | None = None
    # A working year: the leftover (income after tax, contributions and planned spending) is spent,
    # reported as `leftover_spent`, and never deposited. Investing more is a contribution.
    spend_leftover: bool = False
    itemized_deductions: Cents | None = None
    # Schedule A facts (mortgage interest, state and local taxes): the itemized total is computed
    # each gross-up round from the year's MAGI (SALT phasedown). Replaces `itemized_deductions`.
    itemized: ItemizedFacts | None = None
    # Treaty: Social Security left out of US income (taxable only in the residence country even
    # for US citizens, e.g. US-Germany treaty art. 18(5) with art. 1(5)(a)).
    treaty_exempt_social_security: bool = False
    health: HealthYear | None = None  # coverage and cliff inputs; None skips the cliffs
    # Charge the computed health premiums (ACA premium less credit, Medicare Part B, IRMAA) to the
    # cash need. False where a location's own health cost already stands for them.
    charge_health_premiums: bool = True
    conversion: ConversionSpec | None = None  # Roth conversion for the year
    harvest_gains: bool = False  # realize gains in the 0% bracket (see `step_year`)
    # The household's QCD giving is part of `spending`: the QCDs pay that part directly.
    qcd_in_spending: bool = False
    # "Claim at 62 and reinvest": the household cannot spend the Social Security paid this year.
    # Net of the tax the benefit causes it is deposited in `reinvest_account_id` at year end, and
    # the spending is funded from the other buckets. `ss_earnings_test_withheld` is the benefit
    # already withheld (not in the persons' benefits); it is only reported in the trace.
    reinvest_social_security: bool = False
    reinvest_account_id: str | None = None
    ss_earnings_test_withheld: Cents = ZERO
    property_sales: tuple[PropertySaleInput, ...] = ()
    # Rental real estate (schedule E): the taxable net after the passive-loss rules (negative: the
    # loss allowed) and the cash it brings in (rent less vacancy and expenses; the property tax
    # is a local cost and depreciation is not cash).
    rental_taxable_income: SignedCents = ZERO
    rental_cash: SignedCents = ZERO

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        ids = [a.id for a in self.accounts]
        if len(set(ids)) != len(ids):
            raise ValueError("account ids must be unique")
        people = self.household.people
        for a in self.accounts:
            if a.owner not in people:
                raise ValueError(f"{a.id}: owner {a.owner} is not in the household")
        if self.itemized is not None and self.itemized_deductions is not None:
            raise ValueError("give itemized facts or an itemized total, not both")
        if self.medical_expenses > self.spending:
            raise ValueError("medical expenses are part of, so cannot exceed, spending")
        by_id = {a.id: a for a in self.accounts}
        for p in self.sepp_plans:
            acct = by_id.get(p.account_id)
            if acct is None or acct.kind not in {"traditional_ira", "employer_plan"}:
                raise ValueError(f"SEPP plan on {p.account_id!r}: needs an IRA or plan account")
        for w in self.strategy_withdrawals:
            if w.account_id not in by_id:
                raise ValueError(f"strategy withdrawal from unknown account {w.account_id!r}")
        if self.surplus_account_id is not None:
            target = by_id.get(self.surplus_account_id)
            if not isinstance(target, (CashAccount, TaxableAccount)):
                raise ValueError("surplus goes to a cash or taxable account")
        if self.reinvest_social_security:
            reinvest = by_id.get(self.reinvest_account_id or "")
            if not isinstance(reinvest, (CashAccount, TaxableAccount)):
                raise ValueError("reinvested Social Security goes to a taxable or cash account")
        for sale in self.property_sales:
            if sale.account_id is not None and not isinstance(
                by_id.get(sale.account_id), (CashAccount, TaxableAccount)
            ):
                raise ValueError(f"sale of {sale.id!r}: proceeds go to a cash or taxable account")
        if self.distribution_date is not None and self.distribution_date.year != self.year:
            raise ValueError("distribution_date must be in the year")
        if self.conversion is not None:
            for sid in self.conversion.source_ids:
                src = by_id.get(sid)
                if not isinstance(src, (TraditionalIra, EmployerPlan)):
                    raise ValueError(f"conversion source {sid!r}: needs an IRA or plan account")
                if isinstance(src, EmployerPlan) and src.forces_pro_rata:
                    raise ValueError(f"conversion source {sid!r}: plan pays only pro rata")
                tid = self.conversion.target_ids.get(src.owner)
                if not isinstance(by_id.get(tid or ""), RothIra):
                    raise ValueError(f"conversion from {sid!r}: no Roth IRA of {src.owner}")
        return self


class ConversionSpec(Frozen):
    """One year's Roth conversion, resolved by the projection from `RothConversionPlan`.

    `amount` (fixed) or a ceiling: `ceiling` directly, or with `cliff` the threshold of that
    cliff's headroom when it applies this year, else `fallback`; with both, the ceiling amount
    capped at `amount`. `fill_max`: everything convertible (up to `amount`).

    Limits then cap the amount found: each of `limits` (largest amount keeping its metric at or
    under its limit), each cliff in `cliff_limits` that applies this year (its headroom
    threshold), and with `tax_from_taxable` no more withdrawals from retirement accounts for
    spending and tax than without the conversion."""

    source_ids: tuple[str, ...]  # pre-tax accounts, drawn in this order
    target_ids: dict[str, str]  # owner -> that owner's Roth IRA
    amount: Cents | None = None
    ceiling: Ceiling | None = None
    cliff: Literal["aca", "medicaid"] | None = None
    fallback: Ceiling | None = None
    fill_max: bool = False
    limits: tuple[Ceiling, ...] = ()
    cliff_limits: tuple[Literal["aca", "medicaid"], ...] = ()
    # ACA MAGI cap as a share of the poverty line (wins over "aca" in `cliff_limits`), and a buffer
    # taken off whichever ACA target applies.
    aca_fpl_pct: int | None = None
    aca_buffer_usd: int = 0
    # With `cliff="aca"`: the target as a share of the poverty line instead of the cliff's headroom.
    aca_target_fpl_pct: int | None = None
    tax_from_taxable: bool = False
    # Who pays the tax the conversion causes while a person is working: "withdrawals" (extra
    # withdrawals cover it, the year's leftover is unchanged) or "leftover" (this year's leftover
    # pays it before anything is spent; withdrawals cover only what is short).
    tax_paid_from: Literal["withdrawals", "leftover"] = "leftover"
    label: str = ""


YearInput.model_rebuild()


@dataclass
class _Attempt:
    work: _Ledger
    growth: list[GrowthRecord]
    outcomes: list[SeppYearOutcome]
    tax_input: TaxInput
    tax: TaxResult
    supplied: Decimal
    amount: Decimal
    converted: Decimal
    harvested: Decimal
    room: Decimal | None
    local: LocalYearResult | None = None
    itemized: ItemizedResult | None = None
    # Reinvested Social Security: the part of `cost` the benefit itself causes (paid out of the
    # benefit before it is reinvested, so the withdrawals do not cover it).
    ss_tax_caused: Decimal = ZERO
    # Property sales: the part of `cost` the sales' gains cause (paid out of the proceeds).
    sale_tax_caused: Decimal = ZERO  # the part paid out of the reinvested proceeds
    sale_tax_total: Decimal = ZERO  # all the sales' gains cause
    cliffs: CliffYear | None = None  # filled on first use (`cliffs_of`)
    cliffs_done: bool = False
    charge: HealthCharge = field(default_factory=HealthCharge)  # filled by `solve`

    @property
    def cost(self) -> Decimal:
        """Federal tax plus the local net cost: what the withdrawals must also pay for."""
        return self.tax.total_tax + (self.local.net_cost if self.local is not None else ZERO)


class PenaltyLine(Frozen):
    account_id: str
    kind: str  # "early_distribution" or "sepp_recapture"
    base: Cents
    tax: Cents
    rule: str


NO_EARNED_INCOME = (
    "No wages or self-employment income abroad this year: the exclusion is $0. FEIE only "
    "excludes foreign EARNED income; it never covers pensions, 401(k)/IRA withdrawals, Social "
    "Security, interest, dividends, capital gains or rent"
)


class FeieLine(Frozen):
    """One person's Form 2555 for the year (US dollars, Form 2555 line numbers)."""

    owner: str
    test: str  # bona_fide_residence / physical_presence
    eligible: bool
    qualifying_days: int  # line 31 / 38
    days_in_year: int
    foreign_earned_income: Decimal  # line 27 (wages abroad; self-employment not modelled)
    limit: Decimal  # line 40: the maximum exclusion prorated by qualifying days
    exclusion: Decimal  # line 42
    housing_exclusion: Decimal  # line 36
    housing_deduction: Decimal  # line 50
    total_exclusion: Decimal  # line 45 (to Schedule 1 line 8d)
    ira_compensation_excluded: Decimal = ZERO  # lines 36 + 42: not IRA compensation
    warning: str | None = None
    lines: dict[str, Decimal]


class FeieYear(Frozen):
    """The year's foreign earned income exclusion, and the tax with vs without it.

    "Without" re-runs the year's federal return and local tax with the same withdrawals and no
    Form 2555 (the whole projection without FEIE is the comparison's "without FEIE" column)."""

    people: tuple[FeieLine, ...]
    excluded: Decimal  # Schedule 1 line 8d, both spouses
    housing_deduction: Decimal  # Schedule 1 line 24j
    # Income tax on line 15 with the FEITW stacking less the tax on line 15 alone: what the
    # excluded income costs the rest by pushing it into higher brackets.
    stacking_effect: Decimal
    federal_tax: Decimal
    federal_tax_without: Decimal
    foreign_tax_credit: Decimal
    foreign_tax_credit_without: Decimal
    # (federal tax + local net cost) without less with: positive = the exclusion helps.
    tax_saved: Decimal
    notes: list[str] = Field(default_factory=list)


class CashFlow(Frozen):
    wages: Cents
    social_security: Cents
    pension: Cents
    contributions_paid: Cents
    required_distributions: Cents  # RMD and SEPP cash (QCDs go to charity)
    qcds: Cents
    hsa_medical: Cents
    strategy_withdrawals: Cents
    policy_withdrawals: Cents
    spending: Cents
    tax: Cents
    surplus: Cents
    shortfall: Cents
    leftover_spent: Cents = ZERO  # working year: income left after tax and planned spending
    surplus_spent: Cents = ZERO  # non-working year: surplus not reinvested, spent
    sale_proceeds_spent: Cents = ZERO  # sale proceeds (after their tax) that were spent
    reinvested: dict[str, Cents] = Field(default_factory=dict)  # source -> deposited this year
    local_cost: SignedCents = ZERO  # local tax + asset taxes + health - foreign tax credit
    health_premiums: Cents = ZERO  # computed premiums charged: ACA net, Part B, IRMAA


class YearResult(Frozen):
    year: int
    policy: str
    accounts: tuple[Account, ...]  # December 31 balances
    sepp_plans: tuple[SeppPlan, ...]  # state carried into next year
    contributions: tuple[ContributionRecord, ...]
    rmds: tuple[RmdRequirement, ...]
    rmd_groups: tuple[RmdGroup, ...]
    sepp_payments: tuple[SeppPayment, ...]
    sepp_outcomes: tuple[SeppYearOutcome, ...]
    withdrawals: tuple[WithdrawalRecord, ...]
    growth: tuple[GrowthRecord, ...]
    penalties: tuple[PenaltyLine, ...]
    tax_input: TaxInput
    tax: TaxResult
    cash_flow: CashFlow
    shortfall: Cents
    cliffs: CliffYear | None = None
    health_charge: HealthCharge = HealthCharge()  # computed premiums charged to the cash need
    conversions: Cents = ZERO  # converted to Roth IRAs this year
    conversion_ceiling: Ceiling | None = None
    harvested_gains: Cents = ZERO  # gains realized by the 0% harvest
    alt_tax_attributable: Cents = ZERO  # federal tax the alternative holdings' sales cause
    pretax_room: Cents | None = None  # bracket fill: pre-tax room under the ceiling
    local: LocalYearResult | None = None  # local tax and costs (location profile in force)
    itemized: ItemizedResult | None = None
    feie: FeieYear | None = None
    trace: list[TraceEntry]


class _Ledger:
    """Mutable working state inside one step (accounts by id, withdrawals so far)."""

    def __init__(
        self, accounts: Sequence[Account], on: date, births: dict[str, date], rules: TaxRules
    ) -> None:
        self.accounts: dict[str, Account] = {a.id: a for a in accounts}
        self.order = [a.id for a in accounts]
        self.records: list[WithdrawalRecord] = []
        self.on = on
        self.births = births
        self.rules = rules

    def ctx(self, owner: OwnerId, *, sepp: bool = False) -> DrawContext:
        return DrawContext(
            on=self.on, birth_date=self.births[owner], rules=self.rules, sepp_payment=sepp
        )

    def take(
        self,
        account_id: str,
        amount: Decimal,
        purpose: Purpose,
        *,
        sources: tuple[PlanSource, ...] | None = None,
        qcd: bool = False,
        sepp: bool = False,
    ) -> WithdrawalRecord | None:
        account = self.accounts[account_id]
        amount = min(amount, available(account, sources))
        if amount <= 0:
            return None
        updated, record = withdraw(
            account,
            amount,
            self.ctx(account.owner, sepp=sepp),
            purpose=purpose,
            sources=sources,
            qcd=qcd,
        )
        self.accounts[account_id] = updated
        self.records.append(record)
        return record

    def list(self) -> list[Account]:
        return [self.accounts[i] for i in self.order]

    def copy(self) -> _Ledger:
        other = _Ledger([], self.on, self.births, self.rules)
        other.accounts = dict(self.accounts)
        other.order = list(self.order)
        other.records = list(self.records)
        return other


def _sum(values: Sequence[Decimal]) -> Decimal:
    return sum(values, ZERO)


def step_year(
    inp: YearInput,
    rules: TaxRules,
    returns: AccountReturns,
    policy: WithdrawalPolicy | None = None,
    *,
    irmaa_headroom_rules: TaxRules | None = None,
    local: LocalHook | None = None,
    local_without_ss: LocalHook | None = None,
) -> YearResult:
    """Run one year. `rules` must be the rule set for `inp.year` (verified or projected).

    `irmaa_headroom_rules` is the rule set of the premium year this year's MAGI sets (IRMAA
    lookback); give it to get the IRMAA headroom. `local` computes the year's local tax and costs
    (location profile); its net cost is part of the need the withdrawals gross up for.
    `local_without_ss` is `local` with the benefit left out of the local income (reinvested
    Social Security only: the local tax the benefit causes)."""
    policy = policy or BaselineOrder()
    year = inp.year
    if rules.tax_year != year:
        raise ValueError(f"rules are for {rules.tax_year}, the step is for {year}")
    on = inp.distribution_date or date(year, 1, 1)
    hh = inp.household
    people = hh.people
    births = {o: p.birth_date for o, p in people.items()}
    trace: list[TraceEntry] = [
        TraceEntry(
            step="year",
            description=f"{year}: distributions dated {on.isoformat()}; withdrawal policy "
            f"{policy.name}",
        )
    ]
    start = {a.id: a for a in inp.accounts}

    # --- 1. income and contributions ------------------------------------------------------------
    accounts, contributions = apply_contributions(
        inp.accounts,
        inp.contributions,
        year,
        {o: Contributor(p.birth_date, p.wages, p.prior_year_fica_wages) for o, p in people.items()},
        hh.filing_status,
        rules,
    )
    feie_facts = _feie_facts(people, contributions)
    if feie_facts and any(
        isinstance(start[c.account_id], (TraditionalIra, RothIra)) for c in contributions
    ):
        # Pub. 590-A, What Isn't Compensation?: "Foreign earned income and housing cost amounts
        # that are excluded from income" (Roth IRAs too, IRC 408A(c)(2)). The excluded amounts
        # depend only on W-2 wages after plan deferrals, which IRA contributions do not change,
        # so one more pass with them taken out of compensation is exact.
        excluded_comp = {o: _excluded(form_2555(f, rules)) for o, f in feie_facts.items()}
        if any(excluded_comp.values()):
            accounts, contributions = apply_contributions(
                inp.accounts,
                inp.contributions,
                year,
                {
                    o: Contributor(
                        p.birth_date,
                        p.wages,
                        p.prior_year_fica_wages,
                        excluded_compensation=excluded_comp.get(o, ZERO),
                    )
                    for o, p in people.items()
                },
                hh.filing_status,
                rules,
            )
    added = {c.account_id: c.accepted for c in contributions}
    ledger = _Ledger(accounts, on, births, rules)

    # --- 2. required flows -----------------------------------------------------------------------
    sepp_ids = {p.account_id for p in inp.sepp_plans if p.active}
    explicit_on = {w.account_id for w in inp.strategy_withdrawals}
    sepp_payments: list[SeppPayment] = []
    for plan in inp.sepp_plans:
        if not plan.active:
            continue
        account = start[plan.account_id]
        payment = sepp_payment(plan, year, account.total, births[account.owner], rules)
        sepp_payments.append(payment)
        trace.append(payment.trace)
        if not payment.required:
            continue  # the series has run its course; the account is free again
        broken = plan.account_id in explicit_on or added.get(plan.account_id, ZERO) > 0
        ledger.take(plan.account_id, payment.scheduled, "sepp", sepp=not broken)

    for owner, person in people.items():
        if not person.qcd_giving:
            continue
        check_runnable(rules, [Feature.QCD])
        qcd = rules.distributions.qcd
        assert qcd.minimum_age.value is not None and qcd.annual_limit.value is not None
        if not has_reached(person.birth_date, qcd.minimum_age.value, on):
            trace.append(
                TraceEntry(
                    step=f"qcd_{owner}",
                    description=f"No QCD: {owner} is under {qcd.minimum_age.value} on {on}",
                    rules={"distributions.qcd.minimum_age": show(qcd.minimum_age.value)},
                )
            )
            continue
        qcd_iras = [
            i
            for i in ledger.list()
            if isinstance(i, TraditionalIra) and i.owner == owner and i.id not in sepp_ids
        ]
        balances = [i.balance for i in qcd_iras]
        want = min(person.qcd_giving, qcd.annual_limit.value, _sum(balances))
        for ira, part in zip(
            qcd_iras, split_pro_rata(want, balances) if want else [], strict=False
        ):
            if part:
                ledger.take(ira.id, part, "qcd", qcd=True)
        trace.append(
            TraceEntry(
                step=f"qcd_{owner}",
                description="QCD from IRAs (age 70½+, up to the annual limit); counts toward the "
                "IRA RMD and stays out of AGI",
                rules={"distributions.qcd.annual_limit": show(qcd.annual_limit.value)},
                lines={
                    "giving": person.qcd_giving,
                    "qcd": want,
                    "not_as_qcd": person.qcd_giving - want,
                },
            )
        )

    rmds = rmd_requirements(inp.accounts, year, births, rules)
    groups = rmd_groups(rmds)
    trace.extend(r.trace for r in rmds)
    for g in groups:
        counted = _sum([r.amount for r in ledger.records if r.account_id in g.account_ids])
        still = g.required - counted
        if still <= 0:
            continue
        if g.group.startswith("ira:"):
            iras = [ledger.accounts[i] for i in g.account_ids if i not in sepp_ids]
            weights = [available(a) for a in iras]
            share = split_pro_rata(min(still, _sum(weights)), weights) if _sum(weights) else []
            for a, part in zip(iras, share, strict=False):
                if part:
                    ledger.take(a.id, part, "rmd")
        else:
            (plan_id,) = g.account_ids
            if plan_id not in sepp_ids:  # more than the SEPP payment would modify the series
                ledger.take(plan_id, still, "rmd", sources=("pre_tax", "after_tax"))
        taken = _sum([r.amount for r in ledger.records if r.account_id in g.account_ids])
        trace.append(
            TraceEntry(
                step=f"rmd_group_{g.group}",
                description="IRA RMDs aggregated per owner, taken pro rata from the owner's IRAs"
                if g.group.startswith("ira:")
                else "Plan RMD taken from that plan",
                lines={
                    "required": g.required,
                    "counted_qcd_sepp": counted,
                    "taken": taken,
                    "missed": max(g.required - taken, ZERO),
                },
            )
        )

    medical = ZERO
    for a in ledger.list():
        if isinstance(a, Hsa) and medical < inp.medical_expenses:
            want = inp.medical_expenses - medical
            cap = inp.hsa_medical_caps.get(a.id)
            if cap is not None:
                want = min(want, cap)
            r = ledger.take(a.id, want, "medical") if want > 0 else None
            paid = r.amount if r else ZERO
            medical += paid
            if cap is not None and cap < inp.medical_expenses - (medical - paid):
                trace.append(
                    TraceEntry(
                        step=f"hsa_medical_cap_{a.id}",
                        description=(
                            "HSA medical payment capped while working (plan input: "
                            f"{a.id} pays at most {cap} of the year's medical expenses); the rest "
                            "is paid from income and regular funding"
                        ),
                        lines={
                            "medical": inp.medical_expenses,
                            "cap": cap,
                            "paid_by_hsa": paid,
                            "paid_from_income": inp.medical_expenses - medical,
                        },
                    )
                )

    for w in inp.strategy_withdrawals:
        r = ledger.take(w.account_id, w.amount, "strategy", sources=w.sources)
        if r is None or r.amount < w.amount:
            trace.append(
                TraceEntry(
                    step=f"strategy_{w.account_id}",
                    description=f"Strategy withdrawal of {w.amount} cut to what was available",
                )
            )

    # In-plan Roth conversion of after-tax money (mega-backdoor), only where the plan feature is
    # ticked. Modelled assumption: each year, after the year's contributions and required
    # distributions and before growth, the plan's whole after-tax bucket is converted. Basis moves
    # tax-free; earnings are ordinary income that year (IRC 402A(c)(4), Notice 2013-74); the money
    # then sits in the designated Roth sub-balance (RMD-exempt, qualified-distribution rules).
    # Converting before growth means growth after conversion is tax-free Roth growth.
    for plan_acct in ledger.list():
        if not (
            isinstance(plan_acct, EmployerPlan)
            and plan_acct.features.allows_in_plan_roth_conversion
            and plan_acct.after_tax_total > 0
        ):
            continue
        requested = plan_acct.after_tax_total
        rec = ledger.take(plan_acct.id, requested, "conversion", sources=("after_tax",))
        if rec is None:
            continue
        after = ledger.accounts[plan_acct.id]
        assert isinstance(after, EmployerPlan)
        moved_basis = plan_acct.after_tax_basis - after.after_tax_basis
        moved_earnings = plan_acct.after_tax_earnings - after.after_tax_earnings
        ledger.accounts[plan_acct.id] = after.model_copy(
            update={
                "roth_contributions": after.roth_contributions + moved_basis,
                "roth_earnings": after.roth_earnings + moved_earnings,
                "roth_first_contribution_year": year
                if after.roth_first_contribution_year is None
                else after.roth_first_contribution_year,
            }
        )
        trace.append(
            TraceEntry(
                step=f"roth_conversion_{plan_acct.id}",
                description=f"In-plan Roth conversion of after-tax money in {plan_acct.id}: "
                "basis converts tax-free, earnings are ordinary income this year; the whole "
                "after-tax bucket is converted each year before growth",
                lines={
                    "requested": requested,
                    "accepted": rec.amount,
                    "basis": moved_basis,
                    "earnings_taxed": rec.ordinary_income,
                },
            )
        )

    required_cash = _sum([r.amount for r in ledger.records if r.purpose in ("rmd", "sepp")])
    qcds = _sum([r.amount for r in ledger.records if r.qcd])
    strategy_cash = _sum([r.amount for r in ledger.records if r.purpose == "strategy"])
    wages = _sum([p.wages for p in people.values()])
    ss = _sum([p.social_security_benefits for p in people.values()])
    pension = _sum([p.pension for p in people.values()])
    paid_in = _sum([c.household_cash for c in contributions])
    reinvest = inp.reinvest_social_security and ss > 0
    sale_gain = _sum([x.taxable_gain for x in inp.property_sales])
    sale_recapture = _sum([x.recapture for x in inp.property_sales])
    # The share of each sale's price less costs that is not reinvested is spendable cash.
    sale_spendable = _sum(
        [cents((x.price - x.selling_costs) * (ONE - _reinvest_pct(x))) for x in inp.property_sales]
    )
    # With the benefit reinvested it is not cash the household can spend (`reinvest` below).
    base_cash = (
        wages
        + (ZERO if reinvest else ss)
        + pension
        - paid_in
        + required_cash
        + medical
        + strategy_cash
        + inp.rental_cash
        + sale_spendable
    )
    if inp.qcd_in_spending:
        base_cash += qcds  # the giving inside `spending` was paid straight from the IRAs

    # --- 3-5. spending need, policy withdrawals and tax, grossed up ------------------------------
    def penalty_free(account: Account, sources: tuple[PlanSource, ...] | None) -> bool:
        if account.kind not in RETIREMENT_KINDS:
            return True
        return early_exception(account, ledger.ctx(account.owner)) is not None

    def penalty_free_amount(account: Account, sources: tuple[PlanSource, ...] | None) -> Decimal:
        return penalty_free_available(account, ledger.ctx(account.owner), sources)

    pctx = PolicyContext(
        penalty_free=penalty_free,
        excluded=frozenset(sepp_ids | {a.id for a in ledger.list() if isinstance(a, Hsa)}),
        penalty_free_amount=penalty_free_amount,
    )
    spec = inp.conversion
    persons = {
        o: Person(
            age=tax_age_end_of_year(p.birth_date, year),
            blind=p.blind,
            has_valid_ssn=p.has_valid_ssn,
        )
        for o, p in people.items()
    }

    def taxes_of(ti: TaxInput) -> tuple[TaxInput, TaxResult, ItemizedResult | None]:
        """The year's federal tax on `ti`, itemizing when that beats the standard deduction."""
        result = compute_federal_tax(ti, rules)
        found: ItemizedResult | None = None
        facts = inp.itemized
        if facts is not None and (
            facts.mortgage_interest + facts.salt_taxes + facts.other
            > result.standard_deduction.amount
        ):
            # Itemizing can win only above the standard deduction; the SALT limit reads MAGI.
            found = itemized_deductions(facts, result.magi, hh.filing_status, rules)
            ti = ti.model_copy(update={"itemized_deductions": found.total})
            result = compute_federal_tax(ti, rules)
        return ti, result, found

    def run(
        amount: Decimal,
        conversion: Decimal = ZERO,
        harvest: Decimal = ZERO,
        room: Decimal | None = None,
        use: WithdrawalPolicy = policy,
    ) -> _Attempt:
        work = ledger.copy()
        converted = ZERO
        if conversion > 0 and spec is not None:
            left = conversion
            for sid in spec.source_ids:
                if left <= 0:
                    break
                acct = work.accounts[sid]
                srcs: tuple[PlanSource, ...] | None = (
                    ("pre_tax",) if isinstance(acct, EmployerPlan) else None
                )
                r = work.take(sid, left, "conversion", sources=srcs)
                if r is None:
                    continue
                tid = spec.target_ids[acct.owner]
                roth = work.accounts[tid]
                assert isinstance(roth, RothIra)
                work.accounts[tid] = deposit_conversion(
                    roth, year, r.ordinary_income, r.amount - r.ordinary_income
                )
                converted += r.amount
                left -= r.amount
        supplied = ZERO
        if amount > 0:
            ctx = replace(pctx, pretax_room=room)
            for req in use.plan(amount, work.list(), ctx):
                r = work.take(req.account_id, req.amount, "spending", sources=req.sources)
                supplied += r.amount if r else ZERO
        harvested = _harvest(work, harvest) if harvest > 0 else ZERO
        outcomes: list[SeppYearOutcome] = []
        recapture = ZERO
        for plan, payment in zip(
            [p for p in inp.sepp_plans if p.active], sepp_payments, strict=True
        ):
            recs = [r for r in work.records if r.account_id == plan.account_id]
            outcome = settle_sepp_year(
                plan,
                payment,
                distributed=_sum([r.amount for r in recs]),
                excepted_by_sepp=_sum(
                    [
                        r.early_exposed
                        for r in recs
                        if r.exception and r.exception.startswith(SEPP_EXCEPTION_PREFIX)
                    ]
                ),
                additions=added.get(plan.account_id, ZERO),
                exhausted=work.accounts[plan.account_id].total <= 0,
                rules=rules,
            )
            outcomes.append(outcome)
            recapture += outcome.recapture_tax
        growth = [grow(a, returns.rate(year, a))[1] for a in work.list()]
        records = work.records
        tax_input = TaxInput(
            filing_status=hh.filing_status,
            taxpayer=persons["taxpayer"],
            spouse=persons.get("spouse") if hh.filing_status is FilingStatus.MFJ else None,
            mfs_lived_with_spouse=hh.mfs_lived_with_spouse,
            wages=wages - _sum([c.wage_exclusion for c in contributions]),
            taxable_interest=_sum([g.interest for g in growth]),
            ordinary_dividends=_sum([g.dividends for g in growth]),
            qualified_dividends=_sum([g.qualified_dividends for g in growth]),
            long_term_capital_gain=_sum([r.capital_gain for r in records])
            + _sum([g.realized_gains for g in growth])
            + harvested
            + sale_gain,
            collectible_gain=_sum([r.collectible_gain for r in records]),
            retirement_distributions=_sum([r.ordinary_income for r in records])
            + pension
            + _sum([c.taxable_income for c in contributions]),
            social_security_benefits=ZERO if inp.treaty_exempt_social_security else ss,
            adjustments=_sum([c.adjustment for c in contributions]),
            itemized_deductions=inp.itemized_deductions,
            early_distributions_subject_to_additional_tax=_sum(
                [r.additional_tax_base for r in records]
            ),
            sepp_recapture_tax=recapture,
            rental_income=inp.rental_taxable_income,
            unrecaptured_section_1250_gain=sale_recapture,
            foreign_earned_income=tuple(feie_facts.values()),
        )
        without_ss = tax_input.model_copy(update={"social_security_benefits": ZERO})
        without_sale = tax_input.model_copy(
            update={
                "long_term_capital_gain": tax_input.long_term_capital_gain - sale_gain,
                "unrecaptured_section_1250_gain": ZERO,
            }
        )
        tax_input, tax, itemized = taxes_of(tax_input)
        local_year = local(tax_input, tax, records, growth) if local is not None else None
        caused = ZERO
        if reinvest:
            # The tax the benefit causes: the year's federal and local tax with it in income minus
            # the same taxes with it left out (same other income and withdrawals).
            wo_input, wo_tax, _ = taxes_of(without_ss)
            wo_hook = local_without_ss or local
            wo_local = wo_hook(wo_input, wo_tax, records, growth) if wo_hook is not None else None
            with_cost = tax.total_tax + (local_year.net_cost if local_year is not None else ZERO)
            wo_cost = wo_tax.total_tax + (wo_local.net_cost if wo_local is not None else ZERO)
            caused = max(with_cost - wo_cost, ZERO)
        sale_caused = ZERO
        sale_total = ZERO
        if sale_gain + sale_recapture > 0:
            # Same idea for the sales: the year's federal and local tax with the gains in income
            # minus the same year without them (same withdrawals). The proceeds pay it.
            sw_input, sw_tax, _ = taxes_of(without_sale)
            sw_local = local(sw_input, sw_tax, records, growth) if local is not None else None
            sale_total = max(
                tax.total_tax
                + (local_year.net_cost if local_year is not None else ZERO)
                - sw_tax.total_tax
                - (sw_local.net_cost if sw_local is not None else ZERO),
                ZERO,
            )
            shares = _sale_tax_shares(inp.property_sales, sale_total)
            # Only the reinvested share of each sale's proceeds pays its tax out of the deposit;
            # the rest of the tax is an ordinary cost the spendable cash and withdrawals cover.
            sale_caused = _sum([shares[x.id] * _reinvest_pct(x) for x in inp.property_sales])
        return _Attempt(
            sale_tax_total=sale_total,
            ss_tax_caused=caused,
            sale_tax_caused=sale_caused,
            work=work,
            growth=growth,
            outcomes=outcomes,
            tax_input=tax_input,
            tax=tax,
            supplied=supplied,
            amount=amount,
            converted=converted,
            harvested=harvested,
            room=room,
            local=local_year,
            itemized=itemized,
        )

    def cliffs_of(a: _Attempt) -> CliffYear | None:
        if inp.health is None:
            return None
        if not a.cliffs_done:
            a.cliffs = evaluate_cliffs(
                inp.health, a.tax_input, a.tax, rules, irmaa_headroom_rules=irmaa_headroom_rules
            )
            a.cliffs_done = True
        return a.cliffs

    def charge_of(a: _Attempt) -> HealthCharge:
        """Computed premiums of this attempt (the ACA credit moves with its MAGI)."""
        if not inp.charge_health_premiums:
            return HealthCharge()
        return health_charge(cliffs_of(a))[0]

    rmd_year = any(g.required > 0 for g in groups)
    fill_ceiling: Ceiling | None = getattr(policy, "ceiling", None)
    beyond = bool(getattr(policy, "fill_beyond_need", False)) and not rmd_year
    cap_policy = policy if isinstance(policy, MagiCapFill) else None
    if cap_policy is not None:
        fill_ceiling = _aca_cap_ceiling(cap_policy, inp.health, rules)

    def pretax_room(conversion: Decimal) -> Decimal | None:
        """Bracket fill: the pre-tax dollars that bring ordinary taxable income to the ceiling.
        Cap fill: the taxable and pre-tax dollars that bring ACA MAGI to the cap."""
        if fill_ceiling is None:
            return None
        ceiling = fill_ceiling
        probe: WithdrawalPolicy = MagiSourcesOnly() if cap_policy is not None else PreTaxOnly()
        room_tiers = MagiCapFill.MAGI_TIERS if cap_policy is not None else ("pre-tax",)

        def value(x: int) -> Decimal:
            a = run(Decimal(x), conversion, use=probe)
            return metric_value(ceiling.metric, a.tax_input, a.tax)

        tiers = dict(BaselineOrder().tiers([a for a in ledger.list() if a.id not in pctx.excluded]))
        capacity = _sum([penalty_free_amount(a, s) for t in room_tiers for a, s in tiers[t]])
        # Search all of the free pre-tax money: income inside the deduction does not show in
        # ordinary taxable income, so limit - value(0) is no bound.
        return Decimal(largest_within(value, ceiling.limit, capacity))

    solved: dict[Decimal, tuple[_Attempt, int, bool, Decimal]] = {}

    def solve(conversion: Decimal) -> tuple[_Attempt, int, bool, Decimal]:
        """Gross-up: policy withdrawals raised until they cover spending plus the tax they cause
        (returns the attempt, the rounds, whether the accounts ran out, and the gap)."""
        if conversion in solved:
            return solved[conversion]
        room = pretax_room(conversion)
        need_from_policy = max(inp.spending - base_cash, ZERO)
        if beyond and room:
            need_from_policy = max(need_from_policy, room)
        if (
            conversion > 0
            and inp.spend_leftover
            and spec is not None
            and spec.tax_paid_from == "withdrawals"
        ):
            # The conversion's tax is paid by withdrawals, not by this year's leftover: draw the
            # extra tax it causes on top, so the leftover spent is the same as without it.
            first = run(need_from_policy, conversion, room=room)
            first.charge = charge_of(first)
            base = solve(ZERO)[0]
            need_from_policy = cents_up(
                need_from_policy
                + max(first.cost + first.charge.total - base.cost - base.charge.total, ZERO)
            )
        rounds = 0
        while True:
            rounds += 1
            a = run(need_from_policy, conversion, room=room)
            a.charge = charge_of(a)
            gap = (
                inp.spending
                + a.charge.total
                + a.cost
                - a.ss_tax_caused
                - a.sale_tax_caused
                - (base_cash + a.supplied)
            )
            ran_out = a.supplied < need_from_policy
            if gap <= 0 or ran_out or rounds >= MAX_GROSS_UP_ROUNDS:
                break
            need_from_policy = cents_up(need_from_policy + gap)
        solved[conversion] = (a, rounds, ran_out, gap)
        return solved[conversion]

    # Roth conversion (after the RMDs above): a fixed amount, or the largest amount that keeps the
    # year's return under the ceiling once the withdrawals paying its tax are counted too.
    conversion = ZERO
    conversion_ceiling: Ceiling | None = None
    if spec is not None:
        capacity = _sum(
            [
                available(
                    ledger.accounts[s],
                    ("pre_tax",) if isinstance(ledger.accounts[s], EmployerPlan) else None,
                )
                for s in spec.source_ids
            ]
        )
        hi = min(spec.amount, capacity) if spec.amount is not None else capacity

        def cliff_ceiling(cliff: Literal["aca", "medicaid"]) -> Ceiling | None:
            """The cliff's headroom threshold this year (from the year without a conversion),
            or None when the cliff does not apply."""
            base_cliffs = cliffs_of(solve(ZERO)[0])
            room_h = next(
                (
                    h
                    for h in (base_cliffs.headroom if base_cliffs else ())
                    if h.cliff == cliff and h.threshold is not None
                ),
                None,
            )
            if room_h is None or room_h.threshold is None:
                return None
            buffer = Decimal(spec.aca_buffer_usd) if cliff == "aca" else ZERO
            return Ceiling(
                metric="magi_aca" if cliff == "aca" else "magi_medicaid",
                limit=max(room_h.threshold - buffer, ZERO),
                label=room_h.label + (f" less ${buffer:,.0f} buffer" if buffer else ""),
                rule=f"cliffs.{cliff} headroom",
            )

        def aca_cap_ceiling(pct: int) -> Ceiling | None:
            """MAGI target of `pct`% of this year's poverty line less the buffer; None in years
            without ACA coverage (the cap has nothing to protect)."""
            base_cliffs = cliffs_of(solve(ZERO)[0])
            aca = base_cliffs.aca if base_cliffs else None
            if aca is None:
                return None
            buffer = Decimal(spec.aca_buffer_usd)
            return Ceiling(
                metric="magi_aca",
                limit=max(whole_dollars(Decimal(pct) / 100 * aca.poverty_line) - buffer, ZERO),
                label=f"{pct}% of the poverty line ${aca.poverty_line:,.0f}"
                + (f" less ${buffer:,.0f} buffer" if buffer else ""),
                rule="strategy.aca_fpl_pct",
            )

        def within(c: Ceiling, top: Decimal) -> Decimal:
            def conv_value(x: int) -> Decimal:
                a = solve(Decimal(x))[0]
                return metric_value(c.metric, a.tax_input, a.tax)

            return Decimal(largest_within(conv_value, c.limit, top))

        targeted = spec.ceiling is not None or spec.cliff is not None
        if not targeted:
            conversion = hi if (spec.amount is not None or spec.fill_max) else ZERO
        else:
            conversion_ceiling = spec.ceiling
            if spec.cliff is not None:
                conversion_ceiling = (
                    aca_cap_ceiling(spec.aca_target_fpl_pct)
                    if spec.cliff == "aca" and spec.aca_target_fpl_pct is not None
                    else cliff_ceiling(spec.cliff)
                ) or spec.fallback
            if conversion_ceiling is not None:
                conversion = within(conversion_ceiling, hi)
        description = (
            (
                f"largest amount keeping {conversion_ceiling.metric} <= "
                f"{conversion_ceiling.limit} ({conversion_ceiling.label})"
                if conversion_ceiling is not None
                else "the threshold does not apply this year and there is no fallback"
            )
            if targeted
            else (
                "fixed amount, capped at the pre-tax money there"
                if spec.amount is not None
                else "everything convertible"
            )
        )
        rules_shown: dict[str, str] = (
            {conversion_ceiling.rule: show(conversion_ceiling.limit)}
            if conversion_ceiling is not None
            else {}
        )
        lines: dict[str, Decimal] = {"convertible": capacity, "before_limits": conversion}
        limit_ceilings = list(spec.limits)
        for cl in spec.cliff_limits:
            # An explicit percentage replaces the 400% cliff bool, never stacks with it.
            found = (
                aca_cap_ceiling(spec.aca_fpl_pct)
                if cl == "aca" and spec.aca_fpl_pct is not None
                else cliff_ceiling(cl)
            )
            if found is not None:
                limit_ceilings.append(found)
        aca_cap_found: Ceiling | None = None
        for c in limit_ceilings:
            if conversion <= 0:
                break
            if c.rule == "strategy.aca_fpl_pct":
                aca_cap_found = c
            capped = within(c, conversion)
            rules_shown[c.rule] = show(c.limit)
            if capped < conversion:
                description += f"; capped to keep {c.metric} <= {c.limit} ({c.label})"
                lines[f"cap_{c.metric}"] = capped
            conversion = capped
        if aca_cap_found is not None and inp.health is not None:
            # Same margin as the cliff warnings: a conversion landing this close to the cap is one
            # year-end income surprise from crossing it.
            landed = solve(conversion)[0]
            room_left = aca_cap_found.limit - metric_value(
                aca_cap_found.metric, landed.tax_input, landed.tax
            )
            lines["aca_cap_target"] = aca_cap_found.limit
            lines["aca_cap_room"] = room_left
            if room_left <= inp.health.near_cliff_margin:
                description += f"; within ${inp.health.near_cliff_margin:,.0f} of the ACA cap"
        if spec.tax_from_taxable and conversion > 0:

            def from_retirement(a: _Attempt) -> Decimal:
                return _sum(
                    [
                        r.amount
                        for r in a.work.records
                        if r.purpose == "spending"
                        and a.work.accounts[r.account_id].kind in RETIREMENT_KINDS
                    ]
                )

            base_attempt, _, _, base_gap = solve(ZERO)
            base_retire = from_retirement(base_attempt)

            def taxable_pays(x: int) -> bool:
                a, _, _, gap = solve(Decimal(x))
                return from_retirement(a) <= base_retire and gap <= max(base_gap, ZERO)

            capped = Decimal(largest_ok(taxable_pays, conversion))
            if capped < conversion:
                description += "; capped so its tax is paid from cash and taxable accounts only"
                lines["cap_tax_from_taxable"] = capped
            conversion = capped
        lines["converted"] = conversion
        trace.append(
            TraceEntry(
                step="roth_conversion",
                description=f"Roth conversion ({spec.label or 'strategy'}): {description}"
                + "; ordinary income, no 10% additional tax, a new 5-year conversion layer",
                rules=rules_shown,
                lines=lines,
            )
        )

    attempt, rounds, ran_out, gap = solve(conversion)

    # 0% gains harvest: realize gains while nothing about the year gets worse.
    if inp.harvest_gains:
        base = attempt
        base_cliffs = cliffs_of(base)
        gains = _sum(
            [
                max(a.balance - a.cost_basis, ZERO)
                for a in base.work.list()
                if isinstance(a, TaxableAccount) and not is_ss_reinvest(a)
            ]
        )
        top = ltcg_zero_ceiling(rules, hh.filing_status)

        def no_worse(h: int) -> bool:
            a = run(base.amount, conversion, Decimal(h), base.room)
            if a.cost > base.cost or a.tax.taxable_income > top.limit:
                return False
            if base_cliffs is None:
                return True
            cl = cliffs_of(a)
            assert cl is not None
            return (
                cl.aca_credit >= base_cliffs.aca_credit
                and cl.medicaid_eligible == base_cliffs.medicaid_eligible
                and _irmaa_state(cl) == _irmaa_state(base_cliffs)
            )

        unused = max(base.tax.deduction + base.tax.senior_deduction.amount - base.tax.agi, ZERO)
        hi = min(gains, top.limit - base.tax.taxable_income + unused)
        harvest = Decimal(largest_ok(no_worse, hi)) if hi > 0 else ZERO
        if harvest:
            attempt = run(base.amount, conversion, harvest, base.room)
        trace.append(
            TraceEntry(
                step="ltcg_harvest",
                description="0% gains harvest: sell and buy back taxable holdings, realizing "
                "long-term gains (basis rises) up to the top of the 0% bracket, only while the "
                "year's tax, ACA credit, Medicaid status and IRMAA tier stay the same",
                rules={top.rule: show(top.limit)},
                lines={
                    "unrealized_gains": gains,
                    "taxable_income_before": base.tax.taxable_income,
                    "harvested": harvest,
                },
            )
        )

    work, growth, outcomes = attempt.work, attempt.growth, attempt.outcomes
    tax_input, tax, supplied = attempt.tax_input, attempt.tax, attempt.supplied
    if cap_policy is not None:
        if fill_ceiling is None:
            trace.append(
                TraceEntry(
                    step="cap_fill",
                    description="ACA cap fill: no ACA coverage this year, so the baseline order",
                )
            )
        else:
            # Income already counted before any withdrawal (wages, Social Security, RMDs, the
            # conversion): over the cap it is mandatory, so the year is flagged, not drawn against.
            floor = run(ZERO, conversion, use=MagiSourcesOnly())
            floor_magi = metric_value(fill_ceiling.metric, floor.tax_input, floor.tax)
            over = floor_magi > fill_ceiling.limit
            trace.append(
                TraceEntry(
                    step="cap_fill",
                    description=f"ACA cap fill: cash, then taxable and pre-tax money up to "
                    f"{fill_ceiling.label}, then Roth; no penalized money"
                    + (
                        "; income before any withdrawal (RMDs, wages, benefits) is already over "
                        "the cap: unavoidable"
                        if over
                        else ""
                    ),
                    rules={fill_ceiling.rule: show(fill_ceiling.limit)},
                    lines={
                        "magi_room": attempt.room if attempt.room is not None else ZERO,
                        "magi_before_withdrawals": floor_magi,
                        "over_cap_before_draws": Decimal(int(over)),
                    },
                )
            )
    elif attempt.room is not None and fill_ceiling is not None:
        trace.append(
            TraceEntry(
                step="bracket_fill",
                description=f"Bracket fill: pre-tax money up to {fill_ceiling.label}"
                + ("; drawn even past the need (no RMD this year)" if beyond else ""),
                rules={fill_ceiling.rule: show(fill_ceiling.limit)},
                lines={"pretax_room": attempt.room},
            )
        )
    shortfall = max(gap, ZERO)
    surplus = max(-gap, ZERO)
    trace.append(
        TraceEntry(
            step="gross_up",
            description="Policy withdrawals raised to cover spending plus the tax they cause"
            + ("; accounts ran out: shortfall" if shortfall and ran_out else "")
            + ("; did not converge" if shortfall and not ran_out else ""),
            lines={
                "rounds": Decimal(rounds),
                "spending": inp.spending,
                "tax": tax.total_tax,
                **({"health_premiums": attempt.charge.total} if attempt.charge.total else {}),
                **({"local_cost": attempt.local.net_cost} if attempt.local is not None else {}),
                "base_cash": base_cash,
                "policy_withdrawals": supplied,
                "surplus": surplus,
                "shortfall": shortfall,
            },
        )
    )
    if attempt.itemized is not None:
        trace.append(attempt.itemized.trace)
    if attempt.local is not None:
        trace.extend(attempt.local.trace)
    feie = _feie_year(attempt, feie_facts, local, rules, hh.filing_status) if feie_facts else None
    if feie is not None:
        trace.append(
            TraceEntry(
                step="feie_year",
                description="Foreign earned income exclusion (Form 2555): excluded this year, "
                "and the year's tax with vs without it (same withdrawals)"
                + "".join(f"; {n}" for n in feie.notes),
                lines={
                    "excluded": feie.excluded,
                    "housing_deduction": feie.housing_deduction,
                    "stacking_effect": feie.stacking_effect,
                    "federal_tax": feie.federal_tax,
                    "federal_tax_without": feie.federal_tax_without,
                    "foreign_tax_credit": feie.foreign_tax_credit,
                    "foreign_tax_credit_without": feie.foreign_tax_credit_without,
                    "tax_saved": feie.tax_saved,
                },
            )
        )

    # --- 6. cliffs --------------------------------------------------------------------------------
    cliffs = cliffs_of(attempt)  # its "show the math" entries are in `cliffs.trace`
    charge, charge_trace = (
        health_charge(cliffs) if inp.charge_health_premiums else (HealthCharge(), None)
    )
    if charge_trace is not None:
        trace.append(charge_trace)

    # --- 7. end balances -------------------------------------------------------------------------
    ended = [grow(a, returns.rate(year, a))[0] for a in work.list()]
    leftover_spent = ZERO
    surplus_spent = ZERO
    reinvested: dict[str, Cents] = {}
    if surplus and inp.spend_leftover:
        leftover_spent, surplus = surplus, ZERO
        trace.append(
            TraceEntry(
                step="leftover_spent",
                description="Working year: the income left after tax, contributions and planned "
                "spending is spent (extra spending from surplus), not deposited; to invest more, "
                "enter a yearly contribution on an account",
                lines={"leftover_spent": leftover_spent, "planned_spending": inp.spending},
            )
        )
    target_id = inp.surplus_account_id
    if surplus and target_id is not None and any(a.id == target_id for a in ended):
        ended = [_deposit(a, surplus) if a.id == target_id else a for a in ended]
        reinvested["surplus"] = surplus
        trace.append(
            TraceEntry(
                step="surplus",
                description=f"Surplus reinvested in {target_id} at year end (the plan's "
                "'Reinvest surplus' setting, or bracket fill past the need)",
                lines={"surplus": surplus},
            )
        )
        surplus = ZERO
    elif surplus:
        surplus_spent, surplus = surplus, ZERO
        trace.append(
            TraceEntry(
                step="surplus_spent",
                description="Surplus after spending and tax is spent (extra spending from "
                "surplus), not deposited; turn on 'Reinvest surplus' to invest it",
                lines={"surplus_spent": surplus_spent},
            )
        )

    if reinvest:
        # The benefit is paid, taxed and invested: it never reaches `base_cash`, and the tax it
        # causes is paid out of it (the gross-up above leaves that tax out of the withdrawals).
        # A deposit like the surplus, at year end (no growth in the year it is made), with basis
        # equal to the amount; never netted against the gap.
        net = max(ss - attempt.ss_tax_caused, ZERO)
        target = inp.reinvest_account_id
        ended = [_deposit(a, net) if a.id == target else a for a in ended]
        reinvested["social_security"] = net
        trace.append(
            TraceEntry(
                step="ss_reinvest",
                description=f"Social Security reinvested in {target}: the benefit paid (after the "
                "earnings test) less the federal and local income tax it causes (the year's tax "
                "with the benefit in income minus the same year without it), deposited at year "
                "end; spending is funded from the other accounts",
                lines={
                    "gross_benefit": ss + inp.ss_earnings_test_withheld,
                    "earnings_test_withheld": inp.ss_earnings_test_withheld,
                    "tax_caused": attempt.ss_tax_caused,
                    "net_reinvested": net,
                },
            )
        )

    sale_spent = ZERO
    shares = _sale_tax_shares(inp.property_sales, attempt.sale_tax_total)
    for sale in inp.property_sales:
        # The reinvested share of the proceeds never reaches `base_cash`; the tax the gains cause
        # is split over the sales by taxable gain and comes out of the deposit. The rest of the
        # proceeds is spendable cash in `base_cash`. The deposit is at year end, basis = amount.
        tax_share = shares[sale.id]
        net = max(sale.price - sale.selling_costs - tax_share, ZERO)
        pct = _reinvest_pct(sale)
        deposit = max(cents((sale.price - sale.selling_costs) * pct) - cents(tax_share * pct), ZERO)
        sale_spent += cents((sale.price - sale.selling_costs) * (ONE - pct))
        if deposit:
            ended = [_deposit(a, deposit) if a.id == sale.account_id else a for a in ended]
            reinvested["sale_proceeds"] = reinvested.get("sale_proceeds", ZERO) + deposit
        trace.append(
            TraceEntry(
                step=f"property_sale:{sale.id}",
                description=f"Sale of {sale.label}: price less selling costs less basis is the "
                "gain; any IRC 121 exclusion comes off; the taxable gain is long-term capital "
                "gain in the year's tax (stacked on ordinary income, NIIT, state); depreciation "
                "taken lowers the basis and that much of the gain (unrecaptured section 1250 "
                "gain) is taxed as ordinary income here (no 25% slice); the net "
                "proceeds (price - costs - the tax the gain causes: the year's federal and "
                "local tax with it minus without it) are spent this year"
                + (
                    f" except {pct:.0%}, deposited in {sale.account_id} at year end with basis "
                    "equal to the amount (the sale's 'Reinvest proceeds in' option)"
                    if deposit
                    else " (no 'Reinvest proceeds in' account is set)"
                )
                + ". A loss is not "
                "taxed and not carried over" + "".join(f"; {n}" for n in sale.notes),
                lines={
                    "price": sale.price,
                    "selling_costs": sale.selling_costs,
                    "basis": sale.basis,
                    "depreciation_taken": sale.depreciation_taken,
                    "exclusion": sale.exclusion,
                    "gain": sale.gain,
                    "recapture": sale.recapture,
                    "taxable_gain": sale.taxable_gain,
                    "tax": tax_share,
                    "net_proceeds": net,
                    "reinvested": deposit,
                },
            )
        )

    penalties = [
        PenaltyLine(
            account_id=r.account_id,
            kind="early_distribution",
            base=r.additional_tax_base,
            tax=r.additional_tax,
            rule="10% additional tax, IRC 72(t)(1), Form 5329",
        )
        for r in work.records
        if r.additional_tax_base
    ] + [
        PenaltyLine(
            account_id=o.plan.account_id,
            kind="sepp_recapture",
            base=o.recapture_base,
            tax=o.recapture_tax,
            rule="SEPP modification recapture, IRC 72(t)(4)",
        )
        for o in outcomes
        if o.modified
    ]
    trace.extend(c.trace for c in contributions)
    trace.extend(r.trace for r in work.records)
    trace.extend(o.trace for o in outcomes)
    trace.extend(g.trace for g in growth)

    cash_flow = CashFlow(
        wages=wages,
        social_security=ss,
        pension=pension,
        contributions_paid=paid_in,
        required_distributions=required_cash,
        qcds=qcds,
        hsa_medical=medical,
        strategy_withdrawals=strategy_cash,
        policy_withdrawals=supplied,
        spending=inp.spending,
        tax=tax.total_tax,
        surplus=surplus_spent + reinvested.get("surplus", ZERO),  # all but the working leftover
        shortfall=shortfall,
        leftover_spent=leftover_spent,
        surplus_spent=surplus_spent,
        sale_proceeds_spent=sale_spent,
        reinvested=reinvested,
        local_cost=attempt.local.net_cost if attempt.local is not None else ZERO,
        health_premiums=charge.total,
    )
    alt_recs = [r for r in work.records if r.account_kind == "alternative"]
    alt_tax = ZERO
    if alt_recs:
        # The federal tax the sales cause: the year's tax less the same year without their gains.
        coll = _sum([r.collectible_gain for r in alt_recs])
        prop = _sum([r.capital_gain for r in alt_recs])
        _, wo_tax, _ = taxes_of(
            tax_input.model_copy(
                update={
                    "collectible_gain": tax_input.collectible_gain - coll,
                    "long_term_capital_gain": tax_input.long_term_capital_gain - prop,
                }
            )
        )
        alt_tax = max(tax.total_tax - wo_tax.total_tax, ZERO)
        trace.append(
            TraceEntry(
                step="alternative_sales",
                description="Alternative holdings sold this year: proceeds are net of each "
                "holding's cost to sell; the gain is those proceeds less average-cost basis, "
                "taxed as a collectible (ordinary rates, 28% cap) or as property (0/15/20%); "
                "tax attributable = the year's federal tax less the same year without them",
                lines={
                    "proceeds": _sum([r.amount for r in alt_recs]),
                    "sale_cost": _sum([r.trace.lines.get("sale_cost", ZERO) for r in alt_recs]),
                    "collectible_gain": coll,
                    "property_gain": prop,
                    "tax_attributable": alt_tax,
                },
            )
        )
    return YearResult(
        year=year,
        policy=policy.name,
        accounts=tuple(ended),
        sepp_plans=tuple(
            next((o.plan for o in outcomes if o.plan.account_id == p.account_id), p)
            for p in inp.sepp_plans
        ),
        contributions=tuple(contributions),
        rmds=tuple(rmds),
        rmd_groups=tuple(groups),
        sepp_payments=tuple(sepp_payments),
        sepp_outcomes=tuple(outcomes),
        withdrawals=tuple(work.records),
        growth=tuple(growth),
        penalties=tuple(penalties),
        tax_input=tax_input,
        tax=tax,
        cash_flow=cash_flow,
        shortfall=shortfall,
        cliffs=cliffs,
        health_charge=charge,
        conversions=attempt.converted,
        conversion_ceiling=conversion_ceiling,
        harvested_gains=attempt.harvested,
        alt_tax_attributable=alt_tax,
        pretax_room=attempt.room,
        local=attempt.local,
        itemized=attempt.itemized,
        feie=feie,
        trace=trace,
    )


def _feie_facts(
    people: dict[str, PersonYear], contributions: Sequence[ContributionRecord]
) -> dict[str, Form2555Input]:
    """Each claiming person's Form 2555 facts with their foreign wages filled in: W-2 wages
    (gross pay less this person's pre-tax plan deferrals) x the share of the year abroad."""
    out: dict[str, Form2555Input] = {}
    for o, p in people.items():
        if p.form_2555 is None:
            continue
        box1 = max(p.wages - _sum([c.wage_exclusion for c in contributions if c.owner == o]), ZERO)
        foreign = min(cents(box1 * p.foreign_wage_share), box1)
        out[o] = p.form_2555.model_copy(update={"owner": o, "foreign_wages": foreign})
    return out


def _excluded(r: Form2555Result) -> Decimal:
    """Form 2555 lines 36 + 42: the amounts that are not IRA compensation."""
    return r.housing_exclusion + r.foreign_earned_income_exclusion


def _feie_year(
    attempt: _Attempt,
    facts: dict[str, Form2555Input],
    local: LocalHook | None,
    rules: TaxRules,
    status: FilingStatus,
) -> FeieYear:
    tax, ti = attempt.tax, attempt.tax_input
    lines: list[FeieLine] = []
    for o, f in facts.items():
        r = tax.form_2555.get(o) or form_2555(f, rules)
        warning = None
        if r.lines["27"] <= 0:
            warning = NO_EARNED_INCOME
        elif not r.eligible:
            warning = (
                "Does not qualify this year (no qualifying days, or the residence / presence "
                "test is not met): the exclusion is $0"
            )
        lines.append(
            FeieLine(
                owner=o,
                test=f.test.value,
                eligible=r.eligible,
                qualifying_days=r.qualifying_days,
                days_in_year=r.days_in_tax_year,
                foreign_earned_income=r.lines["27"],
                limit=r.lines.get("40", ZERO),
                exclusion=r.foreign_earned_income_exclusion,
                housing_exclusion=r.housing_exclusion,
                housing_deduction=r.housing_deduction,
                total_exclusion=r.total_exclusion,
                ira_compensation_excluded=_excluded(r),
                warning=warning,
                lines=r.lines,
            )
        )
    plain = ti.model_copy(update={"foreign_earned_income": ()})
    tax0 = compute_federal_tax(plain, rules)
    local0 = local(plain, tax0, attempt.work.records, attempt.growth) if local else None
    credit = attempt.local.foreign_tax_credit if attempt.local is not None else ZERO
    credit0 = local0.foreign_tax_credit if local0 is not None else ZERO
    cost = attempt.cost
    cost0 = tax0.total_tax + (local0.net_cost if local0 is not None else ZERO)
    stacking = ZERO
    if tax.feie is not None and tax.taxable_income > 0:
        gains = net_capital_gains(
            whole_dollars(ti.short_term_capital_gain),
            whole_dollars(ti.long_term_capital_gain),
            status,
            rules,
        )
        alone = feie_stacked_tax(
            taxable_income=tax.taxable_income,
            form_2555_amounts=ZERO,
            qualified_dividends=whole_dollars(ti.qualified_dividends),
            net_capital_gain=gains.net_capital_gain,
            status=status,
            rules=rules,
        )
        stacking = whole_dollars(tax.feie.tax) - whole_dollars(alone.tax)
    notes: list[str] = []
    if any(x.warning == NO_EARNED_INCOME for x in lines):
        notes.append("a claiming person has no earned income abroad: nothing is excluded")
    if credit0 > credit:
        notes.append(
            "foreign tax credit lower with FEIE: no credit for foreign tax on excluded income "
            "(IRC 911(d)(6), simplified pro rata)"
        )
    return FeieYear(
        people=tuple(lines),
        excluded=tax.foreign_exclusion,
        housing_deduction=tax.housing_deduction,
        stacking_effect=stacking,
        federal_tax=tax.total_tax,
        federal_tax_without=tax0.total_tax,
        foreign_tax_credit=credit,
        foreign_tax_credit_without=credit0,
        tax_saved=cost0 - cost,
        notes=notes,
    )


def _aca_cap_ceiling(
    policy: MagiCapFill, health: HealthYear | None, rules: TaxRules
) -> Ceiling | None:
    """The cap-fill MAGI limit for the year: `pct`% of the poverty line for the household, less
    the buffer. None when nobody is on an ACA plan (or the household is not US-resident): the
    cap protects a subsidy that is not there."""
    if health is None or not any(p.aca_months for p in health.people):
        return None
    loc = health.location
    if loc is not None and not loc.us_resident:
        return None
    fpl = poverty_line(
        rules.aca.poverty_guidelines_used,
        loc.fpl_area if loc is not None else "contiguous_48_and_dc",
        health.household_size,
        rules.tax_year,
        "aca.poverty_guidelines_used",
    )
    limit = max(whole_dollars(Decimal(policy.pct) / 100 * fpl) - Decimal(policy.buffer), ZERO)
    return Ceiling(
        metric="magi_aca",
        limit=limit,
        label=f"{policy.pct}% of the poverty line ${fpl:,.0f}"
        + (f" less ${policy.buffer:,} buffer" if policy.buffer else ""),
        rule="strategy.magi_cap_fpl_pct",
    )


def _irmaa_state(c: CliffYear) -> list[tuple[str, bool]]:
    return [(r.label, r.over_by is None) for r in c.headroom if r.cliff == "irmaa"]


def _harvest(work: _Ledger, amount: Decimal) -> Decimal:
    """Realize `amount` of long-term gain across taxable accounts pro rata to their unrealized
    gain (a sale and buy-back: balance unchanged, basis raised). Returns the gain realized."""
    ids = [
        i
        for i in work.order
        if isinstance(work.accounts[i], TaxableAccount) and not is_ss_reinvest(work.accounts[i])
    ]
    accts = [work.accounts[i] for i in ids]
    gains = [max(a.balance - a.cost_basis, ZERO) for a in accts if isinstance(a, TaxableAccount)]
    want = min(amount, _sum(gains))
    if want <= 0:
        return ZERO
    for i, a, part in zip(ids, accts, split_pro_rata(want, gains), strict=True):
        if part and isinstance(a, TaxableAccount):
            work.accounts[i] = a.model_copy(update={"cost_basis": a.cost_basis + part})
    return want


def _deposit(account: Account, amount: Decimal) -> Account:
    if isinstance(account, TaxableAccount):
        return account.model_copy(
            update={"balance": account.balance + amount, "cost_basis": account.cost_basis + amount}
        )
    assert isinstance(account, CashAccount)
    return account.model_copy(update={"balance": account.balance + amount})


__all__ = [
    "CashFlow",
    "Household",
    "LocalHook",
    "PenaltyLine",
    "PersonYear",
    "PropertySaleInput",
    "YearInput",
    "YearResult",
    "step_year",
]
