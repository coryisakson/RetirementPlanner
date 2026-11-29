"""The return-path interface every return model implements (stub: fixed rates only for now).

A `ReturnPath` answers "what total return does this account earn in this year?". The one-year
step asks it once per account; fixed, historical and Monte Carlo models (step 12) will implement
the same method, each storing its seed with the result.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol

from planner_engine.accounts.models import Account


class ReturnPath(Protocol):
    def rate(self, year: int, account: Account) -> Decimal: ...


@dataclass(frozen=True)
class FixedReturns:
    """The same rate every year: per account id, else by account kind, else `default`."""

    default: Decimal = Decimal(0)
    by_account: Mapping[str, Decimal] = field(default_factory=dict)
    by_kind: Mapping[str, Decimal] = field(default_factory=dict)

    def rate(self, year: int, account: Account) -> Decimal:
        if account.id in self.by_account:
            return self.by_account[account.id]
        return self.by_kind.get(account.kind, self.default)
