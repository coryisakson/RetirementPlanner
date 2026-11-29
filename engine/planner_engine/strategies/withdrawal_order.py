"""Withdrawal-order policies: given an amount to raise, which accounts (and plan sources) supply it.

The spending strategy decides how much; a `WithdrawalPolicy` decides from where. The one-year step
executes the returned requests and maps each to its tax source. Only the baseline policy exists
so far: cash, then taxable brokerage, then pre-tax (traditional IRAs and the pre-tax and after-tax
parts of plans), then Roth (Roth IRAs, then designated Roth). Inside a tier, accounts a
withdrawal would not be penalized from come first, then input order. HSAs (medical only) and
accounts paying a 72(t) series are never used by the policy.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

from planner_engine.accounts.models import (
    Account,
    CashAccount,
    EmployerPlan,
    PlanSource,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.accounts.money import ZERO, Cents
from planner_engine.accounts.withdrawals import available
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
        taxable: list[Slot] = [(a, None) for a in accounts if isinstance(a, TaxableAccount)]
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
        return [("cash", cash), ("taxable", taxable), ("pre-tax", pre), ("Roth", roth)]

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
