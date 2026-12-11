"""Withdrawals mapped to their tax source, with the rule applied and the early-access test.

Each withdrawal returns the account after it and a `WithdrawalRecord`: the pieces it came from
(sub-balance, tax treatment, taxable amount, amount exposed to the 10% additional tax), the
exception that covers an early withdrawal (or none), and a trace entry.

Tax source rules:
- Taxable brokerage: average cost; basis share = amount x basis / balance, the rest is long-term
  gain (or loss). Cash principal and HSA medical draws are tax-free.
- Alternative holdings: the amount is the cash a sale brings in, net of the holding's cost to sell
  (so the value sold is amount / (1 - sale cost)); average cost, basis cut in proportion to the
  value sold, gain = net proceeds - basis cut. A collectible's gain is its own treatment (ordinary
  rates capped at 28%), crypto's is an ordinary long-term capital gain.
- Traditional IRA and plan pre-tax: ordinary income.
- Roth IRA (Pub. 590-B ch. 2): qualified after 59½ and the 5-year period from the first
  contribution year, so tax-free. Otherwise ordered: regular contributions, conversion layers
  first-in first-out (taxable part, then nontaxable part), then earnings (taxable). A conversion
  layer's taxable part is exposed to the 10% tax until its own 5-year period ends (IRC
  408A(d)(3)(F)), even though it is not income again.
- Designated Roth and after-tax plan money (Pub. 575, separate contracts): a nonqualified
  distribution is pro rata between basis and earnings (IRC 72(e)(8)); designated Roth is
  qualified after 59½ and its own 5-tax-year period of participation.
- Employer plan sources are drawn pro rata over the named sub-balances (all of them when the plan
  forces pro rata distributions).

Early access (IRC 72(t)): the taxable part of a distribution before 59½ gets the 10% additional
tax unless an exception applies: rule of 55 (separation from this plan's employer in or after the
year turning 55; public safety: 50 or 25 years of service), a 72(t) SEPP payment, or a 457(b)
plan (not a 4974(c) qualified plan; rollover money from other plans is not tracked). Disability,
medical, first-home and the other exceptions are not modelled: never assumed.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import ROUND_DOWN, Decimal
from enum import StrEnum
from typing import Any, Literal

from planner_engine.accounts.ages import has_reached, year_reaching
from planner_engine.accounts.models import (
    Account,
    AlternativeAccount,
    CashAccount,
    ConversionLayer,
    EmployerPlan,
    Hsa,
    PlanSource,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.accounts.money import (
    CENT,
    ZERO,
    Cents,
    SignedCents,
    cents,
    split_pro_rata,
)
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import Feature
from planner_engine.tax.common import Frozen, TraceEntry, need, show


class TaxTreatment(StrEnum):
    ORDINARY = "ordinary"  # pre-tax money, and taxable earnings of after-tax plan money
    QUALIFIED_ROTH = "qualified_roth"  # tax-free, out of AGI and MAGI
    NONQUALIFIED_ROTH = "nonqualified_roth"  # earnings of a nonqualified Roth distribution
    BASIS = "basis"  # tax-free return of contributions, conversions, after-tax or cost basis
    CAPITAL_GAIN = "capital_gain"  # brokerage gain (negative for a loss)
    COLLECTIBLE_GAIN = "collectible_gain"  # collectibles (28% rate gain; negative for a loss)
    HSA_MEDICAL = "hsa_medical"  # HSA paying qualified medical expenses


Purpose = Literal["rmd", "qcd", "sepp", "medical", "strategy", "spending", "conversion"]
CONVERSION_EXCEPTION = "Roth conversion: IRC 72(t) does not apply (IRC 408A(d)(3)(A)(ii))"


class SourcePiece(Frozen):
    source: str  # sub-balance, e.g. "pre_tax", "roth.earnings", "conversion_2021.taxable"
    amount: SignedCents
    treatment: TaxTreatment
    taxable: SignedCents  # included in gross income (ordinary or capital gain)
    early_exposed: Cents  # Form 5329 line 1 amount if this is an early distribution
    rule: str


class WithdrawalRecord(Frozen):
    account_id: str
    account_kind: str
    owner: str
    on: date
    purpose: Purpose
    amount: Cents
    pieces: tuple[SourcePiece, ...]
    qcd: bool = False
    ordinary_income: SignedCents  # lines 4b/5b
    capital_gain: SignedCents  # Schedule D, long-term (collectibles are separate)
    early_exposed: Cents  # Form 5329 line 1 share
    exception: str | None  # rule that removes the 10% additional tax, if any
    additional_tax_base: Cents  # Form 5329 line 3 share (exposed amount no exception covers)
    additional_tax: Cents  # rate x base for this withdrawal (the return rounds the total)
    trace: TraceEntry

    @property
    def collectible_gain(self) -> SignedCents:
        """Schedule D 28% rate gain (collectibles) in this withdrawal; negative for a loss."""
        return sum(
            (p.taxable for p in self.pieces if p.treatment is TaxTreatment.COLLECTIBLE_GAIN), ZERO
        )


@dataclass(frozen=True)
class DrawContext:
    """Facts a withdrawal's tax mapping depends on."""

    on: date  # distribution date
    birth_date: date  # account owner
    rules: TaxRules
    sepp_payment: bool = False  # a scheduled payment of a 72(t) series not yet modified


def _rule(ctx: DrawContext, path: str) -> Any:
    """A `distributions.*` rule value by dotted path; blocks the run if it is null."""
    node: Any = ctx.rules
    for part in path.split("."):
        node = getattr(node, part)
    return need(node, path, ctx.rules.tax_year, Feature.EARLY_DISTRIBUTIONS.value)


def penalty_free_age(ctx: DrawContext) -> Decimal:
    age: Decimal = _rule(ctx, "distributions.early.penalty_free_age")
    return age


def early_exception(account: Account, ctx: DrawContext) -> str | None:
    """The 72(t) exception covering a distribution from `account` on `ctx.on`, or None."""
    if isinstance(account, (TraditionalIra, EmployerPlan)) and account.inherited_from is not None:
        return "made to a beneficiary after the owner's death (IRC 72(t)(2)(A)(ii))"
    if has_reached(ctx.birth_date, penalty_free_age(ctx), ctx.on):
        return "age 59½ (IRC 72(t)(2)(A)(i))"
    if ctx.sepp_payment:
        return "substantially equal periodic payments (IRC 72(t)(2)(A)(iv), Notice 2022-6)"
    if isinstance(account, EmployerPlan):
        if account.plan_type == "457b":
            return "457(b) plan: not a 4974(c) qualified plan, 72(t) does not apply"
        sep = account.separation_year
        if sep is not None and ctx.on.year >= sep:
            if account.public_safety_employee:
                age: int = _rule(ctx, "distributions.early.public_safety_separation_age")
                years: int = _rule(ctx, "distributions.early.public_safety_years_of_service")
                service = account.years_of_service_at_separation or 0
                if sep >= year_reaching(ctx.birth_date, Decimal(age)) or service >= years:
                    return (
                        f"public safety separation at {age} or {years} years of service "
                        "(IRC 72(t)(10)), this plan only"
                    )
            age55: int = _rule(ctx, "distributions.early.separation_from_service_age")
            if sep >= year_reaching(ctx.birth_date, Decimal(age55)):
                return (
                    f"separation from service in or after the year turning {age55} "
                    "(rule of 55, IRC 72(t)(2)(A)(v)), this plan only"
                )
    return None


def roth_qualified(first_year: int | None, ctx: DrawContext) -> bool:
    """Age 59½ and past the 5-tax-year period from `first_year` (disability/death not modelled)."""
    age: Decimal = _rule(ctx, "distributions.roth.qualified_distribution_age")
    years: int = _rule(ctx, "distributions.roth.five_year_period_years")
    return (
        first_year is not None
        and ctx.on.year >= first_year + years
        and has_reached(ctx.birth_date, age, ctx.on)
    )


def conversion_seasoned(layer: ConversionLayer, ctx: DrawContext) -> bool:
    """The 5-year period for a conversion starts January 1 of its tax year (Pub. 590-B)."""
    years: int = _rule(ctx, "distributions.roth.five_year_period_years")
    return ctx.on.year >= layer.year + years


def available(account: Account, sources: tuple[PlanSource, ...] | None = None) -> Cents:
    """How much can be withdrawn (from the named plan sources, if given). From an alternative
    holding: the cash a sale of all of it brings in, net of the cost to sell."""
    if isinstance(account, AlternativeAccount):
        return _alt_net(account)
    if isinstance(account, EmployerPlan) and sources is not None and not account.forces_pro_rata:
        return sum((max(account.source_balance(s), ZERO) for s in sources), ZERO)
    return max(account.total, ZERO)


def penalty_free_available(
    account: Account, ctx: DrawContext, sources: tuple[PlanSource, ...] | None = None
) -> Cents:
    """How much of `available` can come out on `ctx.on` without the 10% additional tax.

    Taxable, cash and HSA money always can; a retirement account can when an exception covers it
    (59½, rule of 55 for this plan, 457(b), a SEPP payment). Before that a Roth IRA still gives
    its regular contributions and then each conversion layer past its own 5-year period, in the
    Pub. 590-B order (an unseasoned layer stops the free part). Designated Roth and after-tax plan
    money come out pro rata with earnings, so none of it counts as free.
    """
    have = available(account, sources)
    if account.kind not in {"traditional_ira", "roth_ira", "employer_plan"}:
        return have
    if early_exception(account, ctx) is not None:
        return have
    if isinstance(account, RothIra):
        free = account.contributions
        for layer in account.conversions:
            if not conversion_seasoned(layer, ctx):
                break
            free += layer.total
        return min(free, have)
    return ZERO


def deposit_conversion(
    roth: RothIra, year: int, taxable: Decimal, nontaxable: Decimal = ZERO
) -> RothIra:
    """Add a Roth conversion (or a plan rollover to the Roth IRA) to `year`'s conversion layer.

    The layer keeps its own 5-year period (IRC 408A(d)(3)(F)); a first conversion also starts the
    qualified-distribution clock when the owner had no Roth IRA before."""
    layers = list(roth.conversions)
    if layers and layers[-1].year == year:
        last = layers[-1]
        layers[-1] = last.model_copy(
            update={"taxable": last.taxable + taxable, "nontaxable": last.nontaxable + nontaxable}
        )
    elif layers and layers[-1].year > year:
        raise ValueError(f"{roth.id}: a {year} conversion after a later layer")
    else:
        layers.append(ConversionLayer(year=year, taxable=taxable, nontaxable=nontaxable))
    first = roth.first_contribution_year
    return roth.model_copy(
        update={
            "conversions": tuple(layers),
            "first_contribution_year": year if first is None else min(first, year),
        }
    )


# --- per-type draws ----------------------------------------------------------------------------


def _piece(
    source: str, amount: Decimal, treatment: TaxTreatment, rule: str, *, exposed: bool
) -> SourcePiece:
    taxable = amount if treatment in _TAXABLE else ZERO
    return SourcePiece(
        source=source,
        amount=amount,
        treatment=treatment,
        taxable=taxable,
        early_exposed=max(taxable, ZERO) if exposed else ZERO,
        rule=rule,
    )


_TAXABLE = {
    TaxTreatment.ORDINARY,
    TaxTreatment.NONQUALIFIED_ROTH,
    TaxTreatment.CAPITAL_GAIN,
    TaxTreatment.COLLECTIBLE_GAIN,
}


def _alt_net(a: AlternativeAccount) -> Decimal:
    """Cash from selling all of `a`: the value less the cost to sell, rounded down to the cent."""
    return (a.balance * (1 - a.sale_cost)).quantize(CENT, rounding=ROUND_DOWN)


def _basis_and_earnings(
    amount: Decimal, basis: Decimal, earnings: Decimal
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """Pro rata draw from a basis + earnings contract (IRC 72(e)(8)).

    Returns (basis reduction, earnings reduction, tax-free amount, taxable amount). After a loss
    the tax-free share is capped at the amount drawn.
    """
    total = basis + earnings
    basis_cut = basis if amount == total else cents(basis * amount / total)
    tax_free = min(basis_cut, amount)
    return basis_cut, amount - basis_cut, tax_free, amount - tax_free


def _draw_taxable(a: TaxableAccount, amount: Decimal) -> tuple[TaxableAccount, list[SourcePiece]]:
    basis_cut = a.cost_basis if amount == a.balance else cents(a.cost_basis * amount / a.balance)
    gain = amount - basis_cut
    pieces = [
        _piece(
            "cost_basis",
            basis_cut,
            TaxTreatment.BASIS,
            "average cost basis recovered",
            exposed=False,
        ),
        _piece(
            "gain", gain, TaxTreatment.CAPITAL_GAIN, "long-term capital gain (loss)", exposed=False
        ),
    ]
    return a.model_copy(
        update={"balance": a.balance - amount, "cost_basis": a.cost_basis - basis_cut}
    ), [p for p in pieces if p.amount]


def _draw_alternative(
    a: AlternativeAccount, amount: Decimal
) -> tuple[AlternativeAccount, list[SourcePiece], Decimal]:
    """Returns the account after, the pieces and the value sold (before the cost to sell)."""
    everything = amount >= _alt_net(a)
    sold = a.balance if everything else min(cents(amount / (1 - a.sale_cost)), a.balance)
    basis_cut = a.cost_basis if sold == a.balance else cents(a.cost_basis * sold / a.balance)
    gain = amount - basis_cut
    if a.tax_class == "collectible":
        treatment = TaxTreatment.COLLECTIBLE_GAIN
        why = "collectible: long-term gain at ordinary rates capped at 28% (IRC 1(h)(4))"
    else:
        treatment = TaxTreatment.CAPITAL_GAIN
        why = "property: long-term capital gain at 0/15/20%"
    why += f"; gain is the proceeds net of the {a.sale_cost:.1%} cost to sell less basis"
    pieces = [
        _piece(
            "cost_basis",
            basis_cut,
            TaxTreatment.BASIS,
            "average cost basis recovered",
            exposed=False,
        ),
        _piece("gain", gain, treatment, why, exposed=False),
    ]
    return (
        a.model_copy(update={"balance": a.balance - sold, "cost_basis": a.cost_basis - basis_cut}),
        [p for p in pieces if p.amount],
        sold,
    )


def _draw_roth_ira(
    a: RothIra, amount: Decimal, ctx: DrawContext
) -> tuple[RothIra, list[SourcePiece]]:
    qualified = roth_qualified(a.first_contribution_year, ctx)
    pieces: list[SourcePiece] = []
    left = amount
    contributions = a.contributions
    rule = "qualified Roth IRA distribution (59½ and 5-year period), tax-free"
    take = min(left, contributions)
    if take:
        pieces.append(
            _piece(
                "contributions",
                take,
                TaxTreatment.QUALIFIED_ROTH if qualified else TaxTreatment.BASIS,
                rule
                if qualified
                else "Roth ordering 1: regular contributions, tax- and penalty-free",
                exposed=False,
            )
        )
        contributions -= take
        left -= take
    layers: list[ConversionLayer] = []
    for layer in a.conversions:
        taxable, nontaxable = layer.taxable, layer.nontaxable
        seasoned = conversion_seasoned(layer, ctx)
        for part in ("taxable", "nontaxable"):
            have = taxable if part == "taxable" else nontaxable
            take = min(left, have)
            if not take:
                continue
            exposed = part == "taxable" and not seasoned and not qualified
            if qualified:
                treatment, why = TaxTreatment.QUALIFIED_ROTH, rule
            else:
                treatment = TaxTreatment.BASIS
                why = f"Roth ordering 2: {layer.year} conversion, {part} part; " + (
                    "within its 5-year period, exposed to the 10% tax (IRC 408A(d)(3)(F))"
                    if exposed
                    else "not income again"
                )
            pieces.append(
                SourcePiece(
                    source=f"conversion_{layer.year}.{part}",
                    amount=take,
                    treatment=treatment,
                    taxable=ZERO,
                    early_exposed=take if exposed else ZERO,
                    rule=why,
                )
            )
            left -= take
            if part == "taxable":
                taxable -= take
            else:
                nontaxable -= take
        if taxable or nontaxable:
            layers.append(layer.model_copy(update={"taxable": taxable, "nontaxable": nontaxable}))
    earnings = a.earnings
    if left:
        pieces.append(
            _piece(
                "earnings",
                left,
                TaxTreatment.QUALIFIED_ROTH if qualified else TaxTreatment.NONQUALIFIED_ROTH,
                rule if qualified else "Roth ordering 3: earnings, taxable (nonqualified)",
                exposed=not qualified,
            )
        )
        earnings -= left
    updated = a.model_copy(
        update={"contributions": contributions, "conversions": tuple(layers), "earnings": earnings}
    )
    return updated, pieces


def _draw_plan(
    a: EmployerPlan, amount: Decimal, ctx: DrawContext, sources: tuple[PlanSource, ...] | None
) -> tuple[EmployerPlan, list[SourcePiece]]:
    names: tuple[PlanSource, ...] = (
        ("pre_tax", "after_tax", "roth") if sources is None or a.forces_pro_rata else sources
    )
    names = tuple(s for s in names if a.source_balance(s) > 0)
    parts = split_pro_rata(amount, [a.source_balance(s) for s in names])
    update: dict[str, Decimal] = {}
    pieces: list[SourcePiece] = []
    for source, part in zip(names, parts, strict=True):
        if not part:
            continue
        if source == "pre_tax":
            update["pre_tax"] = a.pre_tax - part
            pieces.append(
                _piece(
                    "pre_tax", part, TaxTreatment.ORDINARY, "pre-tax: ordinary income", exposed=True
                )
            )
        elif source == "after_tax":
            b_cut, e_cut, free, taxed = _basis_and_earnings(
                part, a.after_tax_basis, a.after_tax_earnings
            )
            update["after_tax_basis"] = a.after_tax_basis - b_cut
            update["after_tax_earnings"] = a.after_tax_earnings - e_cut
            rule = "after-tax: basis and earnings pro rata (IRC 72(e)(8), Pub. 575)"
            if free:
                pieces.append(
                    _piece("after_tax.basis", free, TaxTreatment.BASIS, rule, exposed=False)
                )
            if taxed:
                pieces.append(
                    _piece("after_tax.earnings", taxed, TaxTreatment.ORDINARY, rule, exposed=True)
                )
        else:
            b_cut, e_cut, free, taxed = _basis_and_earnings(
                part, a.roth_contributions, a.roth_earnings
            )
            update["roth_contributions"] = a.roth_contributions - b_cut
            update["roth_earnings"] = a.roth_earnings - e_cut
            if roth_qualified(a.roth_first_contribution_year, ctx):
                pieces.append(
                    _piece(
                        "roth",
                        part,
                        TaxTreatment.QUALIFIED_ROTH,
                        "qualified designated Roth distribution (59½ and 5 tax years), tax-free",
                        exposed=False,
                    )
                )
            else:
                rule = "nonqualified designated Roth: contributions and earnings pro rata"
                if free:
                    pieces.append(
                        _piece("roth.contributions", free, TaxTreatment.BASIS, rule, exposed=False)
                    )
                if taxed:
                    pieces.append(
                        _piece(
                            "roth.earnings",
                            taxed,
                            TaxTreatment.NONQUALIFIED_ROTH,
                            rule,
                            exposed=True,
                        )
                    )
    return a.model_copy(update=update), pieces


def withdraw(
    account: Account,
    amount: Decimal,
    ctx: DrawContext,
    *,
    purpose: Purpose,
    sources: tuple[PlanSource, ...] | None = None,
    qcd: bool = False,
) -> tuple[Account, WithdrawalRecord]:
    """Withdraw `amount` (cents) from `account`. Raises ValueError if it is not available."""
    amount = cents(amount)
    if amount <= 0:
        raise ValueError("withdrawal amount must be positive")
    if amount > available(account, sources):
        raise ValueError(
            f"{account.id}: {amount} is more than the {available(account, sources)} available"
        )
    if qcd and not isinstance(account, TraditionalIra):
        raise ValueError("QCDs are made from IRAs only")
    pieces: list[SourcePiece]
    updated: Account
    sold = amount  # alternative holdings: the value sold; the cost to sell is `sold - amount`
    if isinstance(account, CashAccount):
        updated = account.model_copy(update={"balance": account.balance - amount})
        pieces = [_piece("balance", amount, TaxTreatment.BASIS, "cash principal", exposed=False)]
    elif isinstance(account, Hsa):
        if purpose != "medical":
            raise ValueError("HSA withdrawals are modelled for qualified medical expenses only")
        updated = account.model_copy(update={"balance": account.balance - amount})
        pieces = [
            _piece(
                "balance",
                amount,
                TaxTreatment.HSA_MEDICAL,
                "HSA for qualified medical expenses (IRC 223(f)(1))",
                exposed=False,
            )
        ]
    elif isinstance(account, TaxableAccount):
        updated, pieces = _draw_taxable(account, amount)
    elif isinstance(account, AlternativeAccount):
        updated, pieces, sold = _draw_alternative(account, amount)
    elif isinstance(account, TraditionalIra):
        updated = account.model_copy(update={"balance": account.balance - amount})
        if qcd:
            pieces = [
                SourcePiece(
                    source="pre_tax",
                    amount=amount,
                    treatment=TaxTreatment.BASIS,
                    taxable=ZERO,
                    early_exposed=ZERO,
                    rule="qualified charitable distribution: excluded from income (IRC 408(d)(8))",
                )
            ]
        else:
            pieces = [
                _piece(
                    "pre_tax",
                    amount,
                    TaxTreatment.ORDINARY,
                    "traditional IRA: ordinary income",
                    exposed=True,
                )
            ]
    elif isinstance(account, RothIra):
        updated, pieces = _draw_roth_ira(account, amount, ctx)
    else:
        updated, pieces = _draw_plan(account, amount, ctx, sources)

    assert sum((p.amount for p in pieces), ZERO) == amount, "source mix must sum to the withdrawal"
    exposed = sum((p.early_exposed for p in pieces), ZERO)
    exception = None
    if exposed:
        exception = (
            CONVERSION_EXCEPTION if purpose == "conversion" else early_exception(account, ctx)
        )
    base = ZERO if exception else exposed
    rate: Decimal = _rule(ctx, "distributions.early.additional_tax_rate") if base else ZERO
    additional = cents(base * rate)
    ordinary = sum(
        (
            p.taxable
            for p in pieces
            if p.treatment not in (TaxTreatment.CAPITAL_GAIN, TaxTreatment.COLLECTIBLE_GAIN)
        ),
        ZERO,
    )
    gain = sum((p.taxable for p in pieces if p.treatment is TaxTreatment.CAPITAL_GAIN), ZERO)
    lines = {f"{p.source}:{p.treatment.value}": p.amount for p in pieces}
    lines.update(
        {
            "ordinary_income": ordinary,
            "capital_gain": gain,
            "early_exposed": exposed,
            "additional_tax_base": base,
            "additional_tax": additional,
        }
    )
    if isinstance(account, AlternativeAccount):
        lines.update({"value_sold": sold, "sale_cost": sold - amount})
    description = f"{purpose} withdrawal from {account.kind} {account.id}: " + "; ".join(
        dict.fromkeys(p.rule for p in pieces)
    )
    if exposed:
        description += (
            f". Early distribution: {exception}"
            if exception
            else ". Early distribution with no exception: 10% additional tax (Form 5329)"
        )
    trace = TraceEntry(
        step=f"withdrawal_{account.id}",
        description=description,
        rules={"distributions.early.additional_tax_rate": show(rate)} if base else {},
        lines=lines,
    )
    record = WithdrawalRecord(
        account_id=account.id,
        account_kind=account.kind,
        owner=account.owner,
        on=ctx.on,
        purpose=purpose,
        amount=amount,
        pieces=tuple(pieces),
        qcd=qcd,
        ordinary_income=ordinary,
        capital_gain=gain,
        early_exposed=exposed,
        exception=exception,
        additional_tax_base=base,
        additional_tax=additional,
        trace=trace,
    )
    return updated, record
