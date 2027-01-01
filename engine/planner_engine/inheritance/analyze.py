"""What each death passes on, and what the heirs keep after every tax layer.

A death event takes the decedents' December 31 balances of the death year (death is modelled at
the end of the year), the home share and the mortgage share, and splits each account by its
beneficiary designation (default: the surviving spouse, else the heirs equally; a share whose
primary beneficiary died first goes to the contingent beneficiaries, default the heirs equally).
The home passes half to the surviving spouse at a first death (joint ownership assumed), all to
the heirs equally at the last.

Layers, in order: federal estate tax (`estate_tax`; the marital deduction covers what passes to
the spouse, so it falls on the heirs' part, shared pro rata), the inheritance tax of the location
in force in the death year (`local`, each recipient including the spouse), then each heir's
income tax on inherited pre-tax money and HSAs (`schedule`). Taxable accounts and cash reach the
heirs income-tax free with the basis stepped up to the value at death (IRC 1014(a)(1)); Roth
money is tax-free; pre-tax money is income in respect of a decedent (no step-up, 1014(c)).

Not modelled: the IRC 691(c) deduction for estate tax on IRD, foreign death-tax credits and
estate tax treaties (the federal and local layers are both charged in full), state estate taxes,
charitable bequests, trusts, and a non-citizen spouse (2056(d)): the marital deduction assumes a
US-citizen spouse.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from planner_engine.accounts.ages import year_reaching
from planner_engine.accounts.models import (
    Account,
    AlternativeAccount,
    CashAccount,
    ConversionLayer,
    EmployerPlan,
    Hsa,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.accounts.money import ZERO, cents, split_pro_rata
from planner_engine.inheritance.estate_tax import federal_estate_tax
from planner_engine.inheritance.local import local_inheritance_tax
from planner_engine.inheritance.models import (
    SPOUSE,
    BeneficiaryShare,
    DeathEvent,
    EstatePlan,
    EstateTaxResult,
    HeirResult,
    InheritanceResult,
    InheritedAccount,
    LocalInheritanceLine,
)
from planner_engine.inheritance.schedule import (
    HeirTax,
    inherited_schedule,
    payout_plan,
    schedule_trace,
)
from planner_engine.locations.models import LocationProfile
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import RulesBlockedError, rmd_applicable_age
from planner_engine.tax.common import TraceEntry

RulesFor = Callable[[int], TaxRules]

METHOD = (
    "Estate value at death (December 31 of the death year) -> federal estate tax (IRC 2001/2010, "
    "marital deduction 2056) -> inheritance tax of the location in force -> heirs' federal "
    "income tax on inherited pre-tax money (10-year rule / life expectancy, at each heir's own "
    "income and filing status; discounted to the death year at the account's return) -> net. "
    "Taxable accounts get a step-up in basis; Roth money is tax-free."
)


@dataclass(frozen=True)
class EstateContext:
    estate: EstatePlan
    births: dict[str, date]  # owner key -> birth date
    names: dict[str, str]  # account id -> display name
    rates: dict[str, Decimal]  # account id -> the account's return (growth and discount rate)
    rules_for: RulesFor
    inflation: Decimal
    start_year: int


@dataclass
class _Piece:
    """Part of one account passing to heirs, by tax kind."""

    account_id: str
    owner: str
    kind: str  # pretax, roth, taxable, cash, hsa
    value: Decimal
    taxable_share: Decimal = Decimal(1)
    gain: Decimal = ZERO  # taxable accounts: value - basis (wiped out by the step-up)
    shares: dict[str, Decimal] = field(default_factory=dict)  # heir id -> amount


def scale_account(a: Account, f: Decimal) -> Account:
    """`a` with every balance multiplied by `f` (cents): the part going to one beneficiary."""
    if f == 1:
        return a
    if isinstance(a, (CashAccount, TraditionalIra, Hsa)):
        return a.model_copy(update={"balance": cents(a.balance * f)})
    if isinstance(a, (TaxableAccount, AlternativeAccount)):
        return a.model_copy(
            update={"balance": cents(a.balance * f), "cost_basis": cents(a.cost_basis * f)}
        )
    if isinstance(a, RothIra):
        return a.model_copy(
            update={
                "contributions": cents(a.contributions * f),
                "earnings": cents(a.earnings * f),
                "conversions": tuple(
                    ConversionLayer(
                        year=c.year,
                        taxable=cents(c.taxable * f),
                        nontaxable=cents(c.nontaxable * f),
                    )
                    for c in a.conversions
                ),
            }
        )
    assert isinstance(a, EmployerPlan)
    return a.model_copy(
        update={
            k: cents(getattr(a, k) * f)
            for k in (
                "pre_tax",
                "roth_contributions",
                "roth_earnings",
                "after_tax_basis",
                "after_tax_earnings",
            )
        }
    )


def _pieces(a: Account) -> list[_Piece]:
    if isinstance(a, TraditionalIra):
        return [_Piece(a.id, a.owner, "pretax", a.balance)]
    if isinstance(a, EmployerPlan):
        out: list[_Piece] = []
        pre = a.pre_tax + a.after_tax_total
        if pre > 0:
            taxable = a.pre_tax + max(a.after_tax_earnings, ZERO)
            out.append(_Piece(a.id, a.owner, "pretax", pre, min(taxable / pre, Decimal(1))))
        if a.roth_total > 0:
            out.append(_Piece(a.id, a.owner, "roth", a.roth_total, ZERO))
        return out
    if isinstance(a, RothIra):
        return [_Piece(a.id, a.owner, "roth", a.total, ZERO)]
    if isinstance(a, (TaxableAccount, AlternativeAccount)):
        # Alternative holdings pass like brokerage: stepped-up basis, value as entered.
        return [_Piece(a.id, a.owner, "taxable", a.balance, ZERO, a.balance - a.cost_basis)]
    if isinstance(a, Hsa):
        return [_Piece(a.id, a.owner, "hsa", a.balance)]
    return [_Piece(a.id, a.owner, "cash", a.total, ZERO)]


def beneficiaries(
    estate: EstatePlan, account_id: str, spouse_alive: bool
) -> list[BeneficiaryShare]:
    """Who takes the account, after a primary spouse who died first passes to the contingent."""
    heirs_equal = [
        BeneficiaryShare(beneficiary=h.id, share=Decimal(1) / len(estate.heirs))
        for h in estate.heirs
    ]
    d = estate.designation(account_id)
    primary = list(d.primary) if d is not None and d.primary else []
    contingent = list(d.contingent) if d is not None and d.contingent else heirs_equal
    if not primary:
        primary = [BeneficiaryShare(beneficiary=SPOUSE, share=Decimal(1))] if spouse_alive else []
    out: dict[str, Decimal] = {}
    for s in primary:
        if s.beneficiary == SPOUSE and not spouse_alive:
            for c in contingent:
                out[c.beneficiary] = out.get(c.beneficiary, ZERO) + s.share * c.share
        else:
            out[s.beneficiary] = out.get(s.beneficiary, ZERO) + s.share
    if not primary:
        for c in contingent:
            out[c.beneficiary] = out.get(c.beneficiary, ZERO) + c.share
    return [BeneficiaryShare(beneficiary=k, share=v) for k, v in out.items() if v > 0]


def _after_rbd(ctx: EstateContext, a: Account, death_year: int) -> bool:
    """The owner died on or after the required beginning date (April 1 after the first RMD
    year; for a plan with the still-working exception, after the separation year)."""
    birth = ctx.births[a.owner]
    first = year_reaching(birth, rmd_applicable_age(ctx.rules_for(death_year), birth))
    if (
        isinstance(a, EmployerPlan)
        and a.still_working_rmd_exception
        and not a.five_percent_owner
        and (a.separation_year is None or a.separation_year > first)
    ):
        first = a.separation_year if a.separation_year is not None else death_year + 1
    return death_year >= first + 1


def _blocked(err: RulesBlockedError) -> list[str]:
    return [f"{b.path} ({b.needed_by}): {b.todo}" for b in err.blocked]


def _untaxed(
    account_id: str,
    account_name: str,
    kind: str,
    heir_id: str,
    value: Decimal,
    rule_text: str,
    growth_rate: Decimal,
    basis_step_up: Decimal = Decimal(0),
) -> InheritedAccount:
    """An inherited account with no income tax on inheriting (stepped-up basis): the heir gets its
    whole `value`."""
    return InheritedAccount(
        account_id=account_id,
        account_name=account_name,
        kind=kind,
        heir_id=heir_id,
        share=value,
        value=value,
        rule="none",
        rule_text=rule_text,
        policy="",
        growth_rate=growth_rate,
        income_tax=ZERO,
        income_tax_nominal=ZERO,
        after_tax=value,
        basis_step_up=basis_step_up,
    )


def _add_blocked(blocked: list[str], err: RulesBlockedError) -> None:
    """Append `err`'s blocked values to `blocked`, each once."""
    blocked += [b for b in _blocked(err) if b not in blocked]


def death_event(
    ctx: EstateContext,
    *,
    year: int,
    decedents: tuple[str, ...],
    survivor: str | None,
    accounts: Sequence[Account],
    home_value: Decimal,
    debts: Decimal,
    profile: LocationProfile | None,
    usd_per_unit: Decimal,
    dsue: Decimal,
    properties: Sequence[tuple[str, str, Decimal]] = (),
) -> tuple[DeathEvent, list[Account]]:
    """The event and the accounts (or parts) passing to the surviving spouse.

    `properties` are the owned properties (id, label, market value) like the home: each value is
    the decedents' part (half at a first death, the caller decides), passed on by the home's rule.
    """
    estate = ctx.estate
    heirs = {h.id: h for h in estate.heirs}
    spouse_alive = survivor is not None
    to_spouse_accounts: list[Account] = []
    pieces: list[_Piece] = []
    blocked: list[str] = []
    notes: list[str] = []
    trace: list[TraceEntry] = []
    to_spouse = ZERO
    per_decedent_gross: dict[str, Decimal] = {o: ZERO for o in decedents}
    per_decedent_spouse: dict[str, Decimal] = {o: ZERO for o in decedents}
    for a in accounts:
        if a.owner not in decedents or a.total <= 0:
            continue
        per_decedent_gross[a.owner] += a.total
        shares = beneficiaries(estate, a.id, spouse_alive)
        spouse_share = sum((s.share for s in shares if s.beneficiary == SPOUSE), ZERO)
        heir_shares = [s for s in shares if s.beneficiary != SPOUSE]
        spouse_part: Account | None = None
        if spouse_share > 0:
            spouse_part = scale_account(a, spouse_share)
            to_spouse_accounts.append(spouse_part)
            to_spouse += spouse_part.total
            per_decedent_spouse[a.owner] += spouse_part.total
        if not heir_shares:
            continue
        spouse_pieces = _pieces(spouse_part) if spouse_part is not None else []
        for p in _pieces(a):
            sp = next((q for q in spouse_pieces if q.kind == p.kind), None)
            left = p.value - (sp.value if sp is not None else ZERO)
            if left <= 0:
                continue
            parts = split_pro_rata(left, [s.share for s in heir_shares])
            p.value = left
            p.gain = cents(p.gain * left / (left + (sp.value if sp is not None else ZERO)))
            p.shares = {s.beneficiary: v for s, v in zip(heir_shares, parts, strict=True) if v}
            pieces.append(p)
    # Home and properties: each value is the decedents' part (half at a first death, the caller
    # decides); it passes to the spouse at a first death (joint ownership assumed), else to the
    # heirs. Real estate: (name, id, value) in one list, the home first.
    real_estate: list[tuple[str, str, Decimal]] = [("Home", "home", home_value)]
    real_estate += [(label, f"property:{pid}", v) for pid, label, v in properties if v > 0]
    estate_value = sum((v for _, _, v in real_estate), ZERO)
    home_heirs = ZERO
    debts_heirs = debts
    if spouse_alive:
        to_spouse += estate_value
        per_decedent_spouse[decedents[0]] += estate_value
        debts_heirs = ZERO  # the spouse keeps the home and its mortgage
    else:
        home_heirs = estate_value
    for o, part in zip(
        decedents, split_pro_rata(estate_value, [Decimal(1)] * len(decedents)), strict=True
    ):
        per_decedent_gross[o] += part
    if properties and any(v > 0 for _, _, v in properties):
        listed = "; ".join(f"{label} {v:,.2f}" for _, label, v in properties if v > 0)
        notes.append(
            f"Properties: {listed} passes with step-up; sale not modelled (market value at the "
            "end of the year, not the assessed value)"
        )
    gross = sum(per_decedent_gross.values(), ZERO)

    # Federal estate tax, per decedent (each has an exclusion; DSUE goes to the survivor's).
    estate_tax_results: dict[str, EstateTaxResult] = {}
    gifts = estate.adjusted_taxable_gifts
    debt_parts = split_pro_rata(debts, [Decimal(1)] * len(decedents))
    try:
        for o, share_debts in zip(decedents, debt_parts, strict=True):
            r = federal_estate_tax(
                ctx.rules_for(year),
                gross_estate=per_decedent_gross[o],
                debts=share_debts,
                marital_deduction=per_decedent_spouse[o],
                adjusted_taxable_gifts=gifts,
                dsue=dsue if len(decedents) == 1 and not spouse_alive else ZERO,
            )
            estate_tax_results[o] = r
            trace.append(r.trace.model_copy(update={"step": f"estate_tax_{o}"}))
    except RulesBlockedError as err:
        blocked += _blocked(err)
    estate_tax_total = sum((r.tax for r in estate_tax_results.values()), ZERO)
    if len(decedents) > 1:
        notes.append(
            f"Both people are treated as dying at the end of {year}: each estate (own accounts, "
            "half the home) uses its own exclusion, with no portability between them."
        )

    # What each heir receives (gross) and their share of the debts and estate tax.
    received: dict[str, Decimal] = {h: ZERO for h in heirs}
    for p in pieces:
        for h, v in p.shares.items():
            received[h] += v
    real_estate_by_heir: dict[str, list[tuple[str, str, Decimal]]] = {h: [] for h in heirs}
    if home_heirs and heirs:
        for name, rid, value in real_estate:
            if value <= 0:
                continue
            parts = split_pro_rata(value, [Decimal(1)] * len(heirs))
            for h, v in zip(heirs, parts, strict=True):
                received[h] += v
                real_estate_by_heir[h].append((name, rid, v))
    total_to_heirs = sum(received.values(), ZERO)
    weights = [received[h] for h in heirs]
    debt_split = (
        split_pro_rata(min(debts_heirs, total_to_heirs), weights) if total_to_heirs > 0 else []
    )
    tax_split = (
        split_pro_rata(min(estate_tax_total, total_to_heirs), weights) if total_to_heirs > 0 else []
    )
    heir_debts = dict(zip(heirs, debt_split, strict=False))
    heir_estate_tax = dict(zip(heirs, tax_split, strict=False))

    # Local inheritance tax for each recipient.
    local_lines: list[LocalInheritanceLine] = []
    local_heir: dict[str, Decimal] = {}
    local_spouse = ZERO
    if profile is not None and profile.inheritance is not None:
        recipients: list[tuple[str, str, Decimal]] = []
        if to_spouse > 0:
            recipients.append((SPOUSE, "spouse", to_spouse))
        for h, v in received.items():
            if v > 0:
                net = v - heir_debts.get(h, ZERO) - heir_estate_tax.get(h, ZERO)
                recipients.append((h, heirs[h].relationship, max(net, ZERO)))
        for rid, rel, amount in recipients:
            try:
                line = local_inheritance_tax(profile, year, rid, rel, amount, usd_per_unit)
            except RulesBlockedError as err:
                _add_blocked(blocked, err)
                continue
            except ValueError as err:  # e.g. an old profile copy without tax classes
                blocked.append(str(err))
                continue
            if line is None:
                continue
            local_lines.append(line)
            if rid == SPOUSE:
                local_spouse = line.tax
            else:
                local_heir[rid] = line.tax
        trace.append(
            TraceEntry(
                step="inheritance_tax_local",
                description=f"Inheritance tax at {profile.name or profile.id} (location in force "
                f"in {year}): per recipient, received in local currency - allowances, at the "
                "rate of the relationship's tax class",
                rules={"usd_per_unit": str(usd_per_unit)},
                lines={f"{x.heir_id}_tax": x.tax for x in local_lines},
            )
        )

    # Heirs' income tax, pooled per heir and kind (accounts of the same decedent and rule).
    by_heir: dict[str, list[InheritedAccount]] = {h: [] for h in heirs}
    heir_taxers = {
        h: HeirTax(heirs[h], ctx.rules_for, ctx.inflation, ctx.start_year) for h in heirs
    }
    pools: dict[tuple[str, str, str, bool], list[_Piece]] = {}
    for p in pieces:
        for h in p.shares:
            after = False
            if p.kind == "pretax":
                try:
                    after = _after_rbd(ctx, next(a for a in accounts if a.id == p.account_id), year)
                except RulesBlockedError as err:
                    _add_blocked(blocked, err)
            pools.setdefault((h, p.kind, p.owner, after), []).append(p)
    for (h, kind, owner, after), group in pools.items():
        heir = heirs[h]
        value = sum((p.shares[h] for p in group), ZERO)
        if value <= 0:
            continue
        ids = "+".join(dict.fromkeys(p.account_id for p in group))
        name = " + ".join(dict.fromkeys(ctx.names.get(p.account_id, p.account_id) for p in group))
        growth = sum((ctx.rates.get(p.account_id, ZERO) * p.shares[h] for p in group), ZERO)
        growth = (growth / value).quantize(Decimal("0.000001"))
        if kind in ("taxable", "cash"):
            gain = sum((cents(p.gain * p.shares[h] / p.value) for p in group if p.value), ZERO)
            by_heir[h].append(
                _untaxed(
                    ids,
                    name,
                    kind,
                    h,
                    value,
                    "Taxable account: basis stepped up to the value at death (IRC "
                    "1014(a)(1)); no income tax on inheriting"
                    if kind == "taxable"
                    else "Cash: no income tax on inheriting",
                    growth,
                    max(gain, ZERO),
                )
            )
            continue
        if kind == "hsa":
            try:
                # An HSA to a non-spouse is income the heir includes at once (IRC 223(f)(8)(B)).
                tax, _ = heir_taxers[h].extra(year, value)
            except RulesBlockedError as err:
                _add_blocked(blocked, err)
                continue
            by_heir[h].append(
                InheritedAccount(
                    account_id=ids,
                    account_name=name,
                    kind=kind,
                    heir_id=h,
                    share=value,
                    value=value,
                    rule="income_now",
                    rule_text="HSA to a non-spouse: it stops being an HSA and its value is the "
                    f"heir's income for {year} (IRC 223(f)(8)(B))",
                    policy="",
                    growth_rate=growth,
                    income_tax=tax,
                    income_tax_nominal=tax,
                    after_tax=value - tax,
                )
            )
            continue
        taxable_share = (
            sum((p.taxable_share * p.shares[h] for p in group), ZERO) / value
            if kind == "pretax"
            else ZERO
        )
        try:
            plan = payout_plan(heir, kind, year, ctx.births[owner], after, ctx.rules_for(year))
            run, candidates = inherited_schedule(
                plan=plan,
                value=value,
                taxable_share=taxable_share,
                growth=growth,
                heir_tax=heir_taxers[h] if kind == "pretax" else None,
                policy=estate.heir_policy,
            )
        except RulesBlockedError as err:
            _add_blocked(blocked, err)
            continue
        trace.append(schedule_trace(ids, heir, plan.text, run, growth))
        by_heir[h].append(
            InheritedAccount(
                account_id=ids,
                account_name=name,
                kind=kind,
                heir_id=h,
                share=value,
                value=value,
                rule=plan.rule,
                rule_text=plan.text,
                policy=run.label,
                growth_rate=growth,
                income_tax=run.tax,
                income_tax_nominal=run.tax_nominal,
                after_tax=value - run.tax,
                schedule=tuple(run.years),
                candidates=candidates,
            )
        )
    heir_results: list[HeirResult] = []
    for h, heir in heirs.items():
        got = received[h]
        if got <= 0:
            continue
        income_tax = sum((x.income_tax for x in by_heir[h]), ZERO)
        et = heir_estate_tax.get(h, ZERO)
        lt = local_heir.get(h, ZERO)
        d = heir_debts.get(h, ZERO)
        for name, rid, share in real_estate_by_heir[h]:
            if share > 0:
                by_heir[h].append(
                    _untaxed(
                        rid,
                        name,
                        "home" if rid == "home" else "property",
                        h,
                        share,
                        f"{'Home' if rid == 'home' else 'Property'}: basis stepped up "
                        "to the value at death (IRC 1014)",
                        ZERO,
                    )
                )
        heir_results.append(
            HeirResult(
                heir_id=h,
                name=heir.label,
                relationship=heir.relationship,
                received=got,
                debts=d,
                estate_tax=et,
                inheritance_tax=lt,
                income_tax=income_tax,
                net=got - d - et - lt - income_tax,
                accounts=tuple(by_heir[h]),
            )
        )
    if not heirs and total_to_heirs == 0 and not spouse_alive and gross > 0:
        notes.append("No heirs entered: add heirs to see what they receive after tax.")
    event = DeathEvent(
        year=year,
        decedents=decedents,
        survivor=survivor,
        location_id=profile.id if profile is not None else None,
        location_name=(profile.name or profile.id) if profile is not None else "",
        gross_estate=gross,
        debts=debts,
        to_spouse=to_spouse,
        to_heirs=total_to_heirs,
        estate_taxes=estate_tax_results,
        estate_tax=estate_tax_total,
        inheritance_tax=sum((x.tax for x in local_lines), ZERO),
        inheritance_tax_to_spouse=local_spouse,
        local_lines=tuple(local_lines),
        heirs=tuple(heir_results),
        blocked=tuple(blocked),
        notes=tuple(notes),
        trace=trace,
    )
    return event, to_spouse_accounts


def summarize(
    events: Sequence[DeathEvent], estate: EstatePlan, final_deflator: Decimal
) -> InheritanceResult | None:
    """Totals over the events' heir results; None when no heirs are entered."""
    if not estate.heirs:
        return None
    heirs = [h for e in events for h in e.heirs]
    gross = sum((h.received for h in heirs), ZERO)
    debts = sum((h.debts for h in heirs), ZERO)
    et = sum((h.estate_tax for h in heirs), ZERO)
    lt = sum((h.inheritance_tax for h in heirs), ZERO)
    it = sum((h.income_tax for h in heirs), ZERO)
    net = sum((h.net for h in heirs), ZERO)
    by_heir: dict[str, Decimal] = {}
    for h in heirs:
        by_heir[h.heir_id] = by_heir.get(h.heir_id, ZERO) + h.net
    blocked = tuple(dict.fromkeys(b for e in events for b in e.blocked))
    notes = tuple(dict.fromkeys(n for e in events for n in e.notes))
    return InheritanceResult(
        events=tuple(events),
        gross_estate=gross,
        debts=debts,
        estate_tax=et,
        inheritance_tax=lt,
        heirs_income_tax=it,
        tax_on_heirs=et + lt + it,
        net_to_heirs=net,
        net_to_heirs_real=cents(net / final_deflator),
        by_heir=by_heir,
        policy=estate.heir_policy,
        method=METHOD,
        blocked=blocked,
        notes=notes,
    )


__all__ = [
    "METHOD",
    "EstateContext",
    "beneficiaries",
    "death_event",
    "scale_account",
    "summarize",
]
