"""Withdrawal-order policies: given an amount to raise, which accounts (and plan sources) supply it.

The spending strategy decides how much; a `WithdrawalPolicy` decides from where. The one-year step
executes the returned requests and maps each to its tax source. HSAs (medical only) and accounts
paying a 72(t) series are never used by a policy.

- Baseline (the default, unchanged since step 6): cash, then taxable brokerage, then pre-tax
  (traditional IRAs and the pre-tax and after-tax parts of plans), then Roth (Roth IRAs, then
  designated Roth). Inside a tier, accounts a withdrawal would not be penalized from come first,
  then input order.
- The reinvested-Social-Security account (`SS_REINVEST_ID`) is ring-fenced: it is in no tier of
  the other accounts but in its own "reserve" tier, which every policy draws last (after the
  penalized pre-tax and Roth money too) and only for what the other accounts cannot cover. The
  bracket-fill and cap-fill rooms and the 0% gain harvest never count it.
- Alternative holdings (metals, crypto, art and collectibles) are the very last tier in every
  policy, after the reserve: they are sold only when every other account is empty, because a sale
  costs the holding's cost to sell and a collectible's gain is taxed up to 28%. They are in no
  bracket-fill or cap-fill room.
- The tax-aware policies first use only money that comes out without the 10% additional tax
  (`PolicyContext.penalty_free_amount`: 59½, rule of 55 for that plan, 457(b), Roth IRA
  contributions and seasoned conversions), and touch penalized money only when that runs out
  (pre-tax before Roth, so Roth earnings are kept longest).
  - Pre-tax first: pre-tax, cash, taxable, Roth (the "401(k) bridge" before 59½ under the rule
    of 55, against the baseline's brokerage bridge).
  - Proportional: each account pro rata to what it can give.
  - Bracket fill: pre-tax up to `PolicyContext.pretax_room` (the step finds how much pre-tax
    income keeps ordinary taxable income at the ceiling), then cash, taxable, Roth, and pre-tax
    past the ceiling last.
  - Cap fill: cash, then taxable and pre-tax up to `PolicyContext.pretax_room` (the step finds how
    much of those keeps ACA MAGI at the cap), then Roth. Nothing past the cap and nothing
    penalized: what is left over is a shortfall.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

from planner_engine.accounts.models import (
    Account,
    AlternativeAccount,
    CashAccount,
    EmployerPlan,
    PlanSource,
    RothIra,
    TaxableAccount,
    TraditionalIra,
    is_ss_reinvest,
)
from planner_engine.accounts.money import ZERO, Cents, split_pro_rata
from planner_engine.accounts.withdrawals import available
from planner_engine.strategies.ceilings import Ceiling
from planner_engine.tax.common import Frozen


class WithdrawalRequest(Frozen):
    account_id: str
    amount: Cents
    sources: tuple[PlanSource, ...] | None = None  # employer plans only
    reason: str = ""


@dataclass(frozen=True)
class PolicyContext:
    # True when a withdrawal from (account, sources) now would not get the 10% additional tax.
    penalty_free: Callable[[Account, tuple[PlanSource, ...] | None], bool]
    excluded: frozenset[str] = frozenset()  # account ids the policy must not use
    # How much of (account, sources) comes out free of the 10% tax (default: all or nothing).
    penalty_free_amount: Callable[[Account, tuple[PlanSource, ...] | None], Decimal] | None = None
    # Bracket fill: pre-tax dollars that keep ordinary taxable income at the ceiling this year.
    pretax_room: Decimal | None = None

    def free_amount(self, account: Account, sources: tuple[PlanSource, ...] | None) -> Decimal:
        if self.penalty_free_amount is not None:
            return self.penalty_free_amount(account, sources)
        return available(account, sources) if self.penalty_free(account, sources) else ZERO


class WithdrawalPolicy(Protocol):
    name: str

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]: ...


Slot = tuple[Account, tuple[PlanSource, ...] | None]


class BaselineOrder:
    name = "baseline: cash, taxable, pre-tax, Roth"

    def tiers(self, accounts: Sequence[Account]) -> list[tuple[str, list[Slot]]]:
        cash: list[Slot] = [(a, None) for a in accounts if isinstance(a, CashAccount)]
        taxable: list[Slot] = [
            (a, None) for a in accounts if isinstance(a, TaxableAccount) and not is_ss_reinvest(a)
        ]
        reserve: list[Slot] = [(a, None) for a in accounts if is_ss_reinvest(a)]
        alternative: list[Slot] = [(a, None) for a in accounts if isinstance(a, AlternativeAccount)]
        pre: list[Slot] = []
        roth: list[Slot] = []
        for a in accounts:
            if isinstance(a, TraditionalIra):
                pre.append((a, None))
            elif isinstance(a, EmployerPlan):
                if a.forces_pro_rata:
                    pre.append((a, None))
                else:
                    pre.append((a, ("pre_tax", "after_tax")))
        roth += [(a, None) for a in accounts if isinstance(a, RothIra)]
        roth += [
            (a, ("roth",))
            for a in accounts
            if isinstance(a, EmployerPlan) and not a.forces_pro_rata
        ]
        return [
            ("cash", cash),
            ("taxable", taxable),
            ("pre-tax", pre),
            ("Roth", roth),
            ("reserve", reserve),
            ("alternative", alternative),
        ]

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        left = amount
        out: list[WithdrawalRequest] = []
        usable = [a for a in accounts if a.id not in ctx.excluded]
        for tier, slots in self.tiers(usable):
            ordered = sorted(slots, key=lambda s: not ctx.penalty_free(*s))  # stable
            for account, sources in ordered:
                if left <= 0:
                    return out
                take = min(left, available(account, sources))
                if take > ZERO:
                    why = f"baseline order, {tier} tier"
                    if not ctx.penalty_free(account, sources):
                        why += " (early: penalized)"
                    out.append(
                        WithdrawalRequest(
                            account_id=account.id, amount=take, sources=sources, reason=why
                        )
                    )
                    left -= take
        return out


def _key(slot: Slot) -> tuple[str, tuple[PlanSource, ...] | None]:
    return slot[0].id, slot[1]


class _Draws:
    """Requests built so far in one `plan` call; a slot can be asked twice (free, then not)."""

    def __init__(self, ctx: PolicyContext, policy: str) -> None:
        self.ctx = ctx
        self.policy = policy
        self.used: dict[tuple[str, tuple[PlanSource, ...] | None], Decimal] = {}
        self.out: list[WithdrawalRequest] = []

    def left(self, slot: Slot, *, free: bool) -> Decimal:
        account, sources = slot
        cap = self.ctx.free_amount(account, sources) if free else available(account, sources)
        return max(cap - self.used.get(_key(slot), ZERO), ZERO)

    def take(self, slot: Slot, want: Decimal, why: str) -> Decimal:
        want = min(want, available(slot[0], slot[1]) - self.used.get(_key(slot), ZERO))
        if want <= 0:
            return ZERO
        self.used[_key(slot)] = self.used.get(_key(slot), ZERO) + want
        self.out.append(
            WithdrawalRequest(
                account_id=slot[0].id, amount=want, sources=slot[1], reason=f"{self.policy}, {why}"
            )
        )
        return want

    def in_order(
        self, amount: Decimal, slots: Sequence[tuple[str, Slot]], *, free: bool
    ) -> Decimal:
        """Draw up to `amount` from the slots in order; returns what is still needed."""
        left = amount
        for tier, slot in slots:
            if left <= 0:
                break
            left -= self.take(
                slot,
                min(left, self.left(slot, free=free)),
                f"{tier} tier" + ("" if free else " (early: penalized)"),
            )
        return left


def _tiered(accounts: Sequence[Account], ctx: PolicyContext) -> dict[str, list[Slot]]:
    usable = [a for a in accounts if a.id not in ctx.excluded]
    return dict(BaselineOrder().tiers(usable))


# Drawn after everything else, in this order.
LAST_RESORT = ("reserve", "alternative")


def _flat(tiers: dict[str, list[Slot]], order: Sequence[str]) -> list[tuple[str, Slot]]:
    return [(t, s) for t in order for s in tiers[t]]


class PreTaxFirst:
    name = "pre-tax first: pre-tax, cash, taxable, Roth"

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        tiers = _tiered(accounts, ctx)
        d = _Draws(ctx, "pre-tax first")
        left = d.in_order(amount, _flat(tiers, ("pre-tax", "cash", "taxable", "Roth")), free=True)
        left = d.in_order(left, _flat(tiers, ("pre-tax", "Roth")), free=False)
        d.in_order(left, _flat(tiers, LAST_RESORT), free=True)
        return d.out


class Proportional:
    name = "proportional: every account pro rata"

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        slots = _flat(_tiered(accounts, ctx), ("cash", "taxable", "pre-tax", "Roth"))
        d = _Draws(ctx, "proportional")
        left = amount
        for free in (True, False):
            if left <= 0:
                break
            caps = [d.left(s, free=free) for _, s in slots]
            total = sum(caps, ZERO)
            if total <= 0:
                continue
            want = min(left, total)
            for (tier, slot), part in zip(slots, split_pro_rata(want, caps), strict=True):
                left -= d.take(
                    slot, part, f"{tier} share" + ("" if free else " (early: penalized)")
                )
        d.in_order(left, _flat(_tiered(accounts, ctx), LAST_RESORT), free=True)
        return d.out


class BracketFill:
    """Pre-tax up to the year's room under the ceiling, then cash, taxable, Roth, then the rest of
    pre-tax. `fill_beyond_need` is read by the step (it raises the amount to the room in years
    without RMDs)."""

    def __init__(self, ceiling: Ceiling, *, fill_beyond_need: bool = False) -> None:
        self.ceiling = ceiling  # the step sizes `pretax_room` against it
        self.fill_beyond_need = fill_beyond_need
        self.name = f"bracket fill: pre-tax to {ceiling.label}, then taxable, then Roth" + (
            " (fills past the need before RMDs)" if fill_beyond_need else ""
        )

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        tiers = _tiered(accounts, ctx)
        d = _Draws(ctx, "bracket fill")
        room = max(ctx.pretax_room or ZERO, ZERO)
        left = amount
        for tier, slot in _flat(tiers, ("pre-tax",)):
            if left <= 0 or room <= 0:
                break
            got = d.take(
                slot, min(left, room, d.left(slot, free=True)), f"{tier} up to the ceiling"
            )
            left -= got
            room -= got
        left = d.in_order(left, _flat(tiers, ("cash", "taxable", "Roth", "pre-tax")), free=True)
        left = d.in_order(left, _flat(tiers, ("pre-tax", "Roth")), free=False)
        d.in_order(left, _flat(tiers, LAST_RESORT), free=True)
        return d.out


class PreTaxOnly:
    """Probe used by the step to size the bracket-fill room: penalty-free pre-tax money only."""

    name = "probe: penalty-free pre-tax only"

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        d = _Draws(ctx, "probe")
        d.in_order(amount, _flat(_tiered(accounts, ctx), ("pre-tax",)), free=True)
        return d.out


class MagiSourcesOnly:
    """Probe used by the step to size the cap-fill room: penalty-free taxable then pre-tax money,
    the two sources that add to MAGI, in the order `MagiCapFill` draws them."""

    name = "probe: penalty-free taxable and pre-tax only"

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        d = _Draws(ctx, "probe")
        d.in_order(amount, _flat(_tiered(accounts, ctx), MagiCapFill.MAGI_TIERS), free=True)
        return d.out


class MagiCapFill:
    """Spending from sources that leave ACA MAGI alone (cash, Roth) plus as much taxable and
    pre-tax money as keeps MAGI at the cap. The cap is `pct`% of the poverty line less `buffer`,
    resolved by the step each year (it needs the household size and the guidelines in force);
    `pretax_room` is None in a year without ACA coverage, and the baseline order applies then."""

    MAGI_TIERS = ("taxable", "pre-tax")

    def __init__(self, pct: int, buffer: int = 0) -> None:
        self.pct = pct
        self.buffer = buffer
        self.name = f"ACA cap fill: MAGI at most {pct}% of the poverty line" + (
            f" less ${buffer:,}" if buffer else ""
        )

    def plan(
        self, amount: Decimal, accounts: Sequence[Account], ctx: PolicyContext
    ) -> list[WithdrawalRequest]:
        if ctx.pretax_room is None:
            return BaselineOrder().plan(amount, accounts, ctx)
        tiers = _tiered(accounts, ctx)
        d = _Draws(ctx, "cap fill")
        left = d.in_order(amount, _flat(tiers, ("cash",)), free=True)
        room = max(ctx.pretax_room, ZERO)
        for tier, slot in _flat(tiers, self.MAGI_TIERS):
            if left <= 0 or room <= 0:
                break
            got = d.take(
                slot, min(left, room, d.left(slot, free=True)), f"{tier} up to the MAGI cap"
            )
            left -= got
            room -= got
        left = d.in_order(left, _flat(tiers, ("Roth",)), free=True)
        d.in_order(left, _flat(tiers, LAST_RESORT), free=True)  # a shortfall would go unfunded
        return d.out
