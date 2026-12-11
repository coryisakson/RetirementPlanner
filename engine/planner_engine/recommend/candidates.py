"""Candidate grids of the recommendation engine (step 12b), one per decision.

Each decision lists a bounded set of settings; a candidate is the current plan with that one
setting changed (`Option.apply`). Dollar limits (IRA, HSA, 415(c)) come from the start year's
rules table; nothing here is a tax value. Grids:

Working years
- allocation.mix: the household's own mixes (as entered); constant 40 / 60 / 80% stocks; a glide
  from today's share (to the nearest 5%) to 20 points less by the retirement date; 80% -> 50%.
- allocation.placement: uniform split in every account vs tax-efficient placement (stocks in
  Roth/HSA, then taxable; bonds in pre-tax first).
- roth_split:<plan>: Roth share of the employee deferral 0 / 25 / 50 / 75 / 100% (each 401(k)
  with deferrals while its owner still works there).
- after_tax:<plan> (mega-backdoor): no after-tax money / half / all of the 415(c) room left
  after deferrals and the match. Only where the plan's checkboxes allow after-tax contributions
  and an in-plan Roth conversion or in-service rollover (BRIEF 3.2a); the conversion itself is
  not modelled, so the after-tax money keeps its tax-free basis and taxable earnings.
- savings: surplus to brokerage (as entered) / the IRA limit to each Roth IRA held / the HSA
  limit to each HSA held, while anyone works.
- mortgage: keep / prepay $500 or $1,000 a month / pay off in the first retired year from the
  brokerage account (or cash).
Retirement
- spending_strategy: fixed (the plan's spending), 4% fixed real, constant 4%, guardrails,
  buckets, floor and ceiling (80% / 130% of the plan's spending), VPW (the 12a library).
- social_security:<person>: claim at 62 / 65 / 67 / 70.
- withdrawal:<location>: baseline, proportional, pre-tax first, bracket fill to the 12% / 22%
  tops, in that location's years (the whole plan when one location covers retirement).
- conversion:<location>: none / fill to the 12% / 22% / 24% tops in that location's retired
  years (a conversion schedule by year; other years keep a schedule already set, while another
  conversion kind applies to every year until a location's choice replaces it).
- qcd: giving through QCDs off / on (giving entered and an IRA held).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from planner_engine.accounts.ages import date_reaching
from planner_engine.accounts.models import EmployerPlan, Hsa, OwnerId, RothIra, TraditionalIra
from planner_engine.accounts.money import ZERO, cents
from planner_engine.markets.allocation import (
    PLACEMENT_LABELS,
    AllocationPlan,
    Placement,
    household_stock_share,
)
from planner_engine.projection.models import (
    SS_EARLY_LOCKED,
    SS_OFF,
    AccountPlan,
    ContributionPlan,
    PersonPlan,
    Scenario,
)
from planner_engine.rules.models import TaxRules
from planner_engine.strategies.models import (
    CEILING_LABELS,
    BracketCeiling,
    ConversionKind,
    FillLevel,
    RothConversionPlan,
    WithdrawalStrategy,
)
from planner_engine.withdrawals.models import SpendingStrategy

CLAIM_AGES = (62, 65, 67, 70)
ROTH_SHARES = (Decimal(0), Decimal("0.25"), Decimal("0.5"), Decimal("0.75"), Decimal(1))
CONVERSION_LEVELS: tuple[BracketCeiling, ...] = ("bracket_12", "bracket_22", "bracket_24")


@dataclass(frozen=True)
class Option:
    vid: str
    label: str
    value: Any
    apply: Callable[[Scenario], Scenario]


@dataclass(frozen=True)
class DecisionSpec:
    key: str
    section: str  # "working" | "retirement"
    title: str
    grid: str
    current: Callable[[Scenario], tuple[str, str, Any]]  # (vid, label, value) of a plan
    options: Callable[[Scenario], list[Option]] = field(default=lambda s: [])
    location_id: str | None = None
    not_applicable: str | None = None


# --- plan facts -----------------------------------------------------------------------------------


def _works_in(p: PersonPlan, year: int) -> bool:
    if not p.wages:
        return False
    return (
        p.retirement_date is None
        or year < p.retirement_date.year
        or (
            year == p.retirement_date.year
            and (p.retirement_date.month, p.retirement_date.day) > (1, 1)
        )
    )


def first_retired_year(s: Scenario) -> int:
    """First year nobody works (the horizon end + 1 when someone works throughout)."""
    return next(
        (
            y
            for y in range(s.start_year, s.horizon_end + 1)
            if not any(_works_in(p, y) for p in s.people.values())
        ),
        s.horizon_end + 1,
    )


def last_working_year(s: Scenario) -> int | None:
    y = first_retired_year(s) - 1
    return y if y >= s.start_year else None


def location_key(s: Scenario, year: int) -> str | None:
    p = s.location_for(year)
    return p.id if p is not None else None


def retirement_locations(s: Scenario) -> list[tuple[str | None, tuple[int, ...]]]:
    """(location id, its years) for every location in force from the first retired year, in
    order of first appearance."""
    out: dict[str | None, list[int]] = {}
    first = first_retired_year(s)
    for y in range(min(first, s.horizon_end), s.horizon_end + 1):
        out.setdefault(location_key(s, y), []).append(y)
    return [(k, tuple(v)) for k, v in out.items()]


def location_name(s: Scenario, loc: str | None) -> str:
    if loc is None:
        return "United States (no location profile)"
    p = next((x for x in (*s.locations, s.location) if x is not None and x.id == loc), None)
    return (p.name or p.id) if p is not None else loc


def _setting(name: str, value: Any) -> Callable[[Scenario], Scenario]:
    """A candidate that sets one top-level scenario field."""

    def f(sc: Scenario) -> Scenario:
        return sc.model_copy(update={name: value})

    return f


def _strategy_setting(name: str, value: Any) -> Callable[[Scenario], Scenario]:
    def f(sc: Scenario) -> Scenario:
        return sc.model_copy(update={"strategy": sc.strategy.model_copy(update={name: value})})

    return f


def _contributions(plan: ContributionPlan) -> Callable[[AccountPlan], AccountPlan]:
    def f(p: AccountPlan) -> AccountPlan:
        return p.model_copy(update={"contributions": plan})

    return f


def _no_deposit(p: AccountPlan) -> AccountPlan:
    if p.contributions is None:
        return p
    return p.model_copy(
        update={"contributions": p.contributions.model_copy(update={"amount": ZERO})}
    )


def _replace_account(
    s: Scenario, account_id: str, update: Callable[[AccountPlan], AccountPlan]
) -> Scenario:
    accounts = tuple(update(a) if a.account.id == account_id else a for a in s.accounts)
    return s.model_copy(update={"accounts": accounts})


def _pct(x: Decimal) -> str:
    return f"{x:.0%}"


def _rules_value(rules: TaxRules, name: str) -> Decimal | None:
    leaf = getattr(rules.contributions, name)
    v = leaf.value
    return Decimal(v) if v is not None else None


# --- working years --------------------------------------------------------------------------------


def _allocation_mix(base: Scenario) -> DecisionSpec:
    key = "allocation.mix"
    title = "Overall stock/bond mix and glide path to the retirement date"
    grid = (
        "each account's own mix; constant 40 / 60 / 80% stocks; glide from today's share to 20 "
        "points less by the retirement date; glide 80% -> 50%"
    )
    mixes = {p.account.id: p.mix for p in base.accounts}
    # Alternative holdings are outside the stock/bond allocation: never an allocation lever.
    invested = [
        p.account
        for p in base.accounts
        if p.account.kind not in ("cash", "alternative") and p.account.total > 0
    ]
    if not invested:
        return DecisionSpec(
            key, "working", title, grid, _alloc_current, not_applicable="no invested accounts"
        )
    now = household_stock_share([p.account for p in base.accounts], mixes)
    rounded = (now * 20).quantize(Decimal(1)) / 20

    def options(s: Scenario) -> list[Option]:
        placement: Placement = s.allocation.placement if s.allocation else "uniform"
        shapes: list[tuple[Decimal, Decimal | None]] = [
            (Decimal("0.4"), None),
            (Decimal("0.6"), None),
            (Decimal("0.8"), None),
            (rounded, max(rounded - Decimal("0.2"), Decimal("0.2"))),
            (Decimal("0.8"), Decimal("0.5")),
        ]
        out: list[Option] = []
        seen: set[tuple[Decimal, Decimal | None]] = set()
        for a, b in shapes:
            if (a, b) in seen or (b is not None and a == b):
                continue
            seen.add((a, b))
            plan = AllocationPlan(stock_share=a, retirement_stock_share=b, placement=placement)
            out.append(
                Option(
                    _alloc_vid(plan),
                    plan.describe(),
                    plan.model_dump(mode="json"),
                    _setting("allocation", plan),
                )
            )
        out.insert(
            0,
            Option(
                "own_mixes",
                f"each account's own mix (household {_pct(now)} stocks today)",
                None,
                _setting("allocation", None),
            ),
        )
        return out

    return DecisionSpec(key, "working", title, grid, _alloc_current, options)


def _alloc_vid(plan: AllocationPlan | None) -> str:
    if plan is None:
        return "own_mixes"
    end = "" if plan.retirement_stock_share is None else f"-{plan.retirement_stock_share}"
    return f"{plan.stock_share}{end}:{plan.placement}"


def _alloc_current(s: Scenario) -> tuple[str, str, Any]:
    a = s.allocation
    if a is None:
        mixes = {p.account.id: p.mix for p in s.accounts}
        now = household_stock_share([p.account for p in s.accounts], mixes)
        return "own_mixes", f"each account's own mix (household {_pct(now)} stocks today)", None
    return _alloc_vid(a), a.describe(), a.model_dump(mode="json")


def _placement(base: Scenario) -> DecisionSpec:
    key = "allocation.placement"
    title = "Asset location (which asset class sits in which account type)"
    grid = "each account's own mix; the same split everywhere; tax-efficient placement"
    kinds = {
        _tax_type(p.account.kind)
        for p in base.accounts
        if p.account.kind not in ("cash", "alternative")
    }
    if len(kinds) < 2:
        return DecisionSpec(
            key,
            "working",
            title,
            grid,
            _placement_current,
            not_applicable="only one account tax type holds investments",
        )
    mixes = {p.account.id: p.mix for p in base.accounts}
    now = household_stock_share([p.account for p in base.accounts], mixes)

    def options(s: Scenario) -> list[Option]:
        out: list[Option] = []
        placements: tuple[Placement, ...] = ("uniform", "tax_efficient")
        for placement in placements:
            plan = (
                s.allocation.model_copy(update={"placement": placement})
                if s.allocation is not None
                else AllocationPlan(
                    stock_share=now.quantize(Decimal("0.0001")), placement=placement
                )
            )
            out.append(
                Option(
                    placement, PLACEMENT_LABELS[placement], placement, _setting("allocation", plan)
                )
            )
        return out

    return DecisionSpec(key, "working", title, grid, _placement_current, options)


def _tax_type(kind: str) -> str:
    if kind in ("roth_ira", "hsa"):
        return "tax_free"
    return "taxable" if kind == "taxable" else "deferred"


def _placement_current(s: Scenario) -> tuple[str, str, Any]:
    if s.allocation is None:
        return "own_mixes", "each account's own mix", None
    p = s.allocation.placement
    return p, PLACEMENT_LABELS[p], p


def _contributing_plans(s: Scenario) -> list[AccountPlan]:
    out = []
    for p in s.accounts:
        a = p.account
        c = p.contributions
        if not isinstance(a, EmployerPlan) or c is None:
            continue
        owner = s.people[a.owner]
        if not _works_in(owner, s.start_year):
            continue
        if (
            a.separation_year is not None
            and a.separation_year < s.start_year
            and not p.current_employer
        ):
            continue
        out.append(p)
    return out


def _roth_split(base: Scenario) -> list[DecisionSpec]:
    out: list[DecisionSpec] = []
    for plan in _contributing_plans(base):
        if plan.contributions is None or not plan.contributions.employee_deferral:
            continue
        aid = plan.account.id
        name = plan.account.name or aid

        def current(s: Scenario, aid: str = aid) -> tuple[str, str, Any]:
            a = next(p.account for p in s.accounts if p.account.id == aid)
            assert isinstance(a, EmployerPlan)
            return str(a.roth_percentage), f"{_pct(a.roth_percentage)} Roth", str(a.roth_percentage)

        def options(s: Scenario, aid: str = aid) -> list[Option]:
            def setter(share: Decimal) -> Callable[[Scenario], Scenario]:
                def upd(p: AccountPlan) -> AccountPlan:
                    a = p.account.model_copy(update={"roth_percentage": share})
                    return p.model_copy(update={"account": a})

                def f(sc: Scenario) -> Scenario:
                    return _replace_account(sc, aid, upd)

                return f

            return [
                Option(str(x), f"{_pct(x)} Roth, {_pct(1 - x)} pre-tax", str(x), setter(x))
                for x in ROTH_SHARES
            ]

        out.append(
            DecisionSpec(
                f"roth_split:{aid}",
                "working",
                f"{name}: pre-tax vs Roth share of the employee deferral",
                "Roth share 0 / 25 / 50 / 75 / 100%",
                current,
                options,
            )
        )
    return out


def _after_tax(base: Scenario, rules: TaxRules) -> list[DecisionSpec]:
    """Mega-backdoor candidates, only on plans whose checkboxes allow them (acceptance 19)."""
    out: list[DecisionSpec] = []
    limit = _rules_value(rules, "defined_contribution_415c")
    for plan in _contributing_plans(base):
        a = plan.account
        assert isinstance(a, EmployerPlan) and plan.contributions is not None
        aid, name = a.id, a.name or a.id
        key = f"after_tax:{aid}"
        title = f"{name}: after-tax contributions (mega-backdoor)"
        grid = (
            "none / half / all of the 415(c) room left after deferrals and the match; assumes "
            "the after-tax money is converted to Roth in-plan each year (earnings taxed as "
            "ordinary income)"
        )
        c = plan.contributions

        def current(s: Scenario, aid: str = aid) -> tuple[str, str, Any]:
            p = next(p for p in s.accounts if p.account.id == aid)
            amt = p.contributions.after_tax if p.contributions else ZERO
            return str(amt), f"${amt:,.0f}/yr after-tax", str(amt)

        na: str | None = None
        if not a.features.allows_after_tax:
            na = "the plan does not allow after-tax contributions (checkbox unticked)"
        elif not a.features.allows_in_plan_roth_conversion:
            na = (
                "the plan allows no in-plan Roth conversion (checkbox unticked), so after-tax "
                "money would not be converted to Roth each year"
            )
        elif limit is None:
            na = f"the 415(c) limit for {rules.tax_year} is null in the rules (TODO(verify))"
        room = (limit or ZERO) - c.employee_deferral - c.employer
        if na is None and room <= 0:
            na = "no 415(c) room left after deferrals and the match"
        if na is not None:
            out.append(DecisionSpec(key, "working", title, grid, current, not_applicable=na))
            continue

        def options(s: Scenario, aid: str = aid, room: Decimal = room) -> list[Option]:
            def setter(amount: Decimal) -> Callable[[Scenario], Scenario]:
                def f(sc: Scenario) -> Scenario:
                    def upd(p: AccountPlan) -> AccountPlan:
                        cc = p.contributions or ContributionPlan()
                        return p.model_copy(
                            update={"contributions": cc.model_copy(update={"after_tax": amount})}
                        )

                    return _replace_account(sc, aid, upd)

                return f

            amounts = [ZERO, cents(room / 2), cents(room)]
            return [
                Option(str(x), f"${x:,.0f}/yr after-tax (today's $)", str(x), setter(x))
                for x in amounts
            ]

        out.append(DecisionSpec(key, "working", title, grid, current, options))
    return out


def _savings(base: Scenario, rules: TaxRules) -> DecisionSpec:
    key = "savings"
    title = "Where savings beyond the 401(k) go: IRA, HSA or brokerage"
    grid = (
        "brokerage (surplus as entered); the IRA limit to each Roth IRA; the HSA limit to each HSA"
    )
    last = last_working_year(base)

    def current(s: Scenario) -> tuple[str, str, Any]:
        targets = sorted(
            p.account.id
            for p in s.accounts
            if isinstance(p.account, (RothIra, Hsa))
            and p.contributions is not None
            and p.contributions.amount > 0
        )
        if not targets:
            return "brokerage", "surplus to the brokerage account / cash", "brokerage"
        return ",".join(targets), "contributions to " + ", ".join(targets), targets

    if last is None:
        return DecisionSpec(key, "working", title, grid, current, not_applicable="nobody works")
    roths = [p for p in base.accounts if isinstance(p.account, RothIra)]
    hsas = [p for p in base.accounts if isinstance(p.account, Hsa)]
    ira = _rules_value(rules, "ira")
    ira_catch = _rules_value(rules, "ira_catch_up_50_plus")
    hsa_family = _rules_value(rules, "hsa_family")
    hsa_self = _rules_value(rules, "hsa_self_only")
    if not roths and not hsas:
        return DecisionSpec(
            key,
            "working",
            title,
            grid,
            current,
            not_applicable="no Roth IRA or HSA account to send savings to (add one to compare)",
        )

    def amount_for(p: AccountPlan) -> Decimal | None:
        owner = base.people[p.account.owner]
        age = base.start_year - owner.birth_date.year
        if isinstance(p.account, RothIra):
            if ira is None:
                return None
            return ira + ((ira_catch or ZERO) if age >= 50 else ZERO)
        cov = p.contributions.hsa_coverage if p.contributions else "family"
        return hsa_family if cov == "family" else hsa_self

    def setter(targets: list[AccountPlan]) -> Callable[[Scenario], Scenario]:
        def f(sc: Scenario) -> Scenario:
            for t in targets:
                amt = amount_for(t)
                if amt is None:
                    continue
                cov = t.contributions.hsa_coverage if t.contributions else "family"
                plan = ContributionPlan(
                    amount=amt, hsa_coverage=cov, indexed=True, while_working=False, end_year=last
                )
                sc = _replace_account(sc, t.account.id, _contributions(plan))
            return sc

        return f

    def combo(targets: list[AccountPlan]) -> Callable[[Scenario], Scenario]:
        def f(sc: Scenario) -> Scenario:
            return setter(targets)(clear(sc))

        return f

    def clear(sc: Scenario) -> Scenario:
        for t in (*roths, *hsas):
            sc = _replace_account(sc, t.account.id, _no_deposit)
        return sc

    def options(s: Scenario) -> list[Option]:
        out = [Option("brokerage", "surplus to the brokerage account / cash", "brokerage", clear)]
        groups = [
            (roths, "the IRA limit to each Roth IRA"),
            (hsas, "the HSA limit to each HSA"),
        ]
        for targets, label in groups:
            usable = [t for t in targets if amount_for(t) is not None]
            if usable:
                ids = sorted(t.account.id for t in usable)
                out.append(
                    Option(
                        ",".join(ids),
                        f"{label} while anyone works ({', '.join(ids)})",
                        ids,
                        combo(usable),
                    )
                )
        if len([o for o in out if o.vid != "brokerage"]) == 2:
            both = [t for t in (*roths, *hsas) if amount_for(t) is not None]
            ids = sorted(t.account.id for t in both)
            out.append(
                Option(
                    ",".join(ids),
                    "both: IRA and HSA limits",
                    ids,
                    combo(both),
                )
            )
        return out

    return DecisionSpec(key, "working", title, grid, current, options)


def _mortgage(base: Scenario) -> DecisionSpec:
    key = "mortgage"
    title = "Mortgage: keep, prepay or plan a payoff date"
    grid = (
        "keep; prepay $500 / $1,000 a month; pay off in the first retired year from brokerage "
        "(or cash)"
    )

    def current(s: Scenario) -> tuple[str, str, Any]:
        m = s.mortgage
        if m is None:
            return "none", "no mortgage", None
        if m.policy == "accelerate":
            return f"prepay:{m.extra_monthly}", f"prepay ${m.extra_monthly:,.0f}/month", m.policy
        if m.policy == "payoff":
            return (
                f"payoff:{m.payoff_year}:{m.payoff_account_id}",
                f"pay off in {m.payoff_year} from {m.payoff_account_id}",
                m.policy,
            )
        return "keep", "keep (contract payments)", "keep"

    m = base.mortgage
    if m is None or m.balance <= 0:
        return DecisionSpec(
            key, "working", title, grid, current, not_applicable="no mortgage entered"
        )
    payoff_year = max(first_retired_year(base), base.start_year + 1)
    source = next(
        (p.account.id for p in base.accounts if p.account.kind == "taxable"),
        next((p.account.id for p in base.accounts if p.account.kind == "cash"), None),
    )

    def options(s: Scenario) -> list[Option]:
        mm = s.mortgage
        assert mm is not None
        out = [
            Option(
                "keep",
                "keep (contract payments)",
                "keep",
                _setting(
                    "mortgage",
                    mm.model_copy(
                        update={"policy": "keep", "extra_monthly": ZERO, "payoff_year": None}
                    ),
                ),
            )
        ]
        for extra in (Decimal(500), Decimal(1000)):
            out.append(
                Option(
                    f"prepay:{extra}",
                    f"prepay ${extra:,.0f}/month",
                    "accelerate",
                    _setting(
                        "mortgage",
                        mm.model_copy(update={"policy": "accelerate", "extra_monthly": extra}),
                    ),
                )
            )
        if source is not None and payoff_year <= s.horizon_end:
            out.append(
                Option(
                    f"payoff:{payoff_year}:{source}",
                    f"pay off in {payoff_year} from {source}",
                    "payoff",
                    _setting(
                        "mortgage",
                        mm.model_copy(
                            update={
                                "policy": "payoff",
                                "payoff_year": payoff_year,
                                "payoff_account_id": source,
                            }
                        ),
                    ),
                )
            )
        return out

    return DecisionSpec(key, "working", title, grid, current, options)


# --- retirement -----------------------------------------------------------------------------------


def _spending(base: Scenario) -> DecisionSpec:
    key = "spending_strategy"
    title = "Withdrawal (spending) strategy and its settings"
    grid = (
        "fixed (the plan's spending); 4% fixed real; constant 4%; guardrails; buckets (2 years "
        "cash, 6 bonds); floor and ceiling (4% between 80% and 130% of the plan's spending); VPW"
    )

    def current(s: Scenario) -> tuple[str, str, Any]:
        st = s.spending.strategy
        return _spend_vid(st), st.describe(), st.model_dump(mode="json")

    annual = base.spending.annual

    def options(s: Scenario) -> list[Option]:
        start = s.spending.strategy.start_year
        shapes = [
            SpendingStrategy(kind="fixed", start_year=start),
            SpendingStrategy(kind="fixed_real", start_year=start),
            SpendingStrategy(kind="constant_percent", start_year=start),
            SpendingStrategy(kind="guardrails", start_year=start),
            SpendingStrategy(kind="buckets", start_year=start),
            SpendingStrategy(
                kind="floor_ceiling",
                start_year=start,
                floor=cents(annual * Decimal("0.8")),
                ceiling=cents(annual * Decimal("1.3")),
            ),
            SpendingStrategy(kind="vpw", start_year=start),
        ]
        return [
            Option(
                _spend_vid(st),
                st.describe(),
                st.model_dump(mode="json"),
                _spending_setting(st),
            )
            for st in shapes
        ]

    loc = location_key(base, min(first_retired_year(base), base.horizon_end))
    return DecisionSpec(key, "retirement", title, grid, current, options, location_id=loc)


def _spending_setting(st: SpendingStrategy) -> Callable[[Scenario], Scenario]:
    def f(sc: Scenario) -> Scenario:
        return sc.model_copy(update={"spending": sc.spending.model_copy(update={"strategy": st})})

    return f


def _spend_vid(st: SpendingStrategy) -> str:
    return st.kind if st.kind != "floor_ceiling" else f"{st.kind}:{st.floor}:{st.ceiling}"


def _social_security(base: Scenario) -> list[DecisionSpec]:
    out: list[DecisionSpec] = []
    for owner, p in base.people.items():
        who = p.name or owner
        key = f"social_security:{owner}"
        title = f"{who}: Social Security claiming age"
        if base.never_claim_social_security or base.ss_claim_early_reinvest:
            out.append(
                DecisionSpec(
                    key,
                    "retirement",
                    title,
                    "",
                    lambda s: ("none", "Social Security switched off", None),
                    not_applicable=SS_OFF if base.never_claim_social_security else SS_EARLY_LOCKED,
                )
            )
            continue

        def current(s: Scenario, owner: OwnerId = owner) -> tuple[str, str, Any]:
            ss = s.people[owner].social_security
            if ss is None or ss.pia_monthly is None:
                return "none", "already claiming or none", None
            return str(ss.claim_age_years), f"claim at {ss.claim_age_years}", ss.claim_age_years

        ss = p.social_security
        if ss is None or ss.pia_monthly is None:
            out.append(
                DecisionSpec(
                    key,
                    "retirement",
                    title,
                    "",
                    current,
                    not_applicable="no PIA entered (already claiming or none)",
                )
            )
            continue

        def options(s: Scenario, owner: OwnerId = owner) -> list[Option]:
            def setter(age: int) -> Callable[[Scenario], Scenario]:
                def f(sc: Scenario) -> Scenario:
                    person = sc.people[owner]
                    assert person.social_security is not None
                    new = person.social_security.model_copy(
                        update={"claim_age_years": age, "claim_age_months": 0}
                    )
                    return sc.model_copy(
                        update={owner: person.model_copy(update={"social_security": new})}
                    )

                return f

            return [Option(str(a), f"claim at {a}", a, setter(a)) for a in CLAIM_AGES]

        claim_year = p.birth_date.year + ss.claim_age_years
        loc = location_key(base, min(max(claim_year, base.start_year), base.horizon_end))
        out.append(
            DecisionSpec(
                key,
                "retirement",
                title,
                "claim at 62 / 65 / 67 / 70",
                current,
                options,
                location_id=loc,
            )
        )
    return out


WITHDRAWALS: tuple[tuple[str, str, WithdrawalStrategy], ...] = (
    (
        "baseline",
        "baseline order: cash, taxable, pre-tax, Roth",
        WithdrawalStrategy(kind="baseline"),
    ),
    (
        "proportional",
        "proportional: every account pro rata",
        WithdrawalStrategy(kind="proportional"),
    ),
    (
        "pretax_first",
        "pre-tax first, then taxable, then Roth",
        WithdrawalStrategy(kind="pretax_first"),
    ),
    (
        "bracket_fill:bracket_12",
        "bracket fill: pre-tax to the top of the 12% bracket, then taxable, then Roth",
        WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_12"),
    ),
    (
        "bracket_fill:bracket_22",
        "bracket fill: pre-tax to the top of the 22% bracket, then taxable, then Roth",
        WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_22"),
    ),
)


def _w_vid(w: WithdrawalStrategy) -> str:
    if w.kind == "bracket_fill":
        return f"bracket_fill:{w.ceiling}" + (":beyond" if w.fill_beyond_need else "")
    return w.kind


def _w_label(w: WithdrawalStrategy) -> str:
    vid = _w_vid(w)
    return next((label for v, label, _ in WITHDRAWALS if v == vid), vid.replace("_", " "))


def _withdrawal(base: Scenario, loc: str | None, single: bool) -> DecisionSpec:
    name = location_name(base, loc)
    key = f"withdrawal:{loc or 'us'}"
    title = f"Account withdrawal order at {name}"
    grid = "baseline; proportional; pre-tax first; bracket fill to the 12% / 22% tops"

    def get(s: Scenario) -> WithdrawalStrategy:
        if loc is not None and loc in s.strategy.withdrawal_by_location:
            return s.strategy.withdrawal_by_location[loc]
        return s.strategy.withdrawal

    def current(s: Scenario) -> tuple[str, str, Any]:
        w = get(s)
        return _w_vid(w), _w_label(w), w.model_dump(mode="json")

    def options(s: Scenario) -> list[Option]:
        def setter(w: WithdrawalStrategy) -> Callable[[Scenario], Scenario]:
            def f(sc: Scenario) -> Scenario:
                st = sc.strategy
                if single or loc is None:
                    st = st.model_copy(update={"withdrawal": w, "withdrawal_by_location": {}})
                else:
                    st = st.model_copy(
                        update={"withdrawal_by_location": {**st.withdrawal_by_location, loc: w}}
                    )
                return sc.model_copy(update={"strategy": st})

            return f

        return [
            Option(v, label, w.model_dump(mode="json"), setter(w)) for v, label, w in WITHDRAWALS
        ]

    return DecisionSpec(key, "retirement", title, grid, current, options, location_id=loc)


def _conversion(base: Scenario, loc: str | None, years: tuple[int, ...]) -> DecisionSpec:
    name = location_name(base, loc)
    key = f"conversion:{loc or 'us'}"
    title = f"Roth conversions while at {name} ({years[0]}-{years[-1]})"
    grid = "none / fill to the top of the 12% / 22% / 24% bracket each year at this location"
    yrs = set(years)

    def current(s: Scenario) -> tuple[str, str, Any]:
        c = s.strategy.roth_conversion
        if c.kind == "none":
            return "none", "no conversions", None
        if c.kind == "schedule":
            levels = {c.fill[y] for y in yrs if y in c.fill}
            amounts = [y for y in yrs if y in c.schedule]
            if not levels and not amounts:
                return "none", "no conversions", None
            if len(levels) == 1 and not amounts:
                lv = next(iter(levels))
                return f"fill:{lv}", _fill_label(lv), lv
            return "schedule", "a conversion schedule (as entered)", "schedule"
        return f"plan:{c.kind}", f"as entered: {c.kind.replace('_', ' ')}", c.kind

    pretax = any(isinstance(p.account, (TraditionalIra, EmployerPlan)) for p in base.accounts)
    if not pretax:
        return DecisionSpec(
            key,
            "retirement",
            title,
            grid,
            current,
            location_id=loc,
            not_applicable="no pre-tax accounts to convert",
        )

    def options(s: Scenario) -> list[Option]:
        def setter(level: FillLevel | None) -> Callable[[Scenario], Scenario]:
            def f(sc: Scenario) -> Scenario:
                c = sc.strategy.roth_conversion
                fill: dict[int, FillLevel] = dict(c.fill) if c.kind == "schedule" else {}
                sched = dict(c.schedule) if c.kind == "schedule" else {}
                for y in yrs:
                    fill.pop(y, None)
                    sched.pop(y, None)
                    if level is not None:
                        fill[y] = level
                kind: ConversionKind = "schedule" if (fill or sched) else "none"
                plan = RothConversionPlan(kind=kind, schedule=sched, fill=fill, limits=c.limits)
                return sc.model_copy(
                    update={"strategy": sc.strategy.model_copy(update={"roth_conversion": plan})}
                )

            return f

        out = [Option("none", "no conversions", None, setter(None))]
        for lv in CONVERSION_LEVELS:
            out.append(Option(f"fill:{lv}", _fill_label(lv), lv, setter(lv)))
        return out

    return DecisionSpec(key, "retirement", title, grid, current, options, location_id=loc)


def _fill_label(level: FillLevel) -> str:
    what = "most the limits allow" if level == "max" else CEILING_LABELS[level]
    return f"convert to the {what} each year"


def _qcd(base: Scenario) -> DecisionSpec:
    key = "qcd"
    title = "Give through qualified charitable distributions (QCDs) from 70½"
    s0 = base.strategy

    def current(s: Scenario) -> tuple[str, str, Any]:
        on = s.strategy.use_qcd
        return ("on" if on else "off"), ("QCDs on" if on else "QCDs off"), on

    na = None
    if not s0.charitable_giving:
        na = "no charitable giving entered"
    elif not any(isinstance(p.account, TraditionalIra) for p in base.accounts):
        na = "QCDs come only from IRAs (no traditional IRA held)"
    if na:
        return DecisionSpec(key, "retirement", title, "off / on", current, not_applicable=na)

    def options(s: Scenario) -> list[Option]:
        return [
            Option(
                v,
                label,
                on,
                _strategy_setting("use_qcd", on),
            )
            for v, label, on in (("off", "QCDs off", False), ("on", "QCDs on", True))
        ]

    ages = [date_reaching(p.birth_date, Decimal("70.5")).year for p in base.people.values()]
    year = min(max(min(ages), base.start_year), base.horizon_end)
    return DecisionSpec(
        key, "retirement", title, "off / on", current, options, location_id=location_key(base, year)
    )


def decision_specs(base: Scenario, rules: TaxRules) -> list[DecisionSpec]:
    """Every decision of the plan, in coordinate-search order."""
    specs: list[DecisionSpec] = [
        _allocation_mix(base),
        _placement(base),
        *_roth_split(base),
        *_after_tax(base, rules),
        _savings(base, rules),
        _mortgage(base),
        _spending(base),
        *_social_security(base),
    ]
    locs = retirement_locations(base)
    single = len(locs) <= 1
    for loc, years in locs:
        specs.append(_withdrawal(base, loc, single))
        specs.append(_conversion(base, loc, years))
    specs.append(_qcd(base))
    return specs


__all__ = [
    "DecisionSpec",
    "Option",
    "decision_specs",
    "first_retired_year",
    "last_working_year",
    "location_key",
    "location_name",
    "retirement_locations",
]
