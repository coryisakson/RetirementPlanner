"""Schedule A itemized deductions the mortgage strategy produces: home mortgage interest (line 8a)
and state and local taxes (line 5e, limited).

Interest on acquisition debt above the limit is cut pro rata (Pub. 936 average-balance method:
interest x limit / average balance). The SALT limit is reduced by the phasedown rate times
modified AGI over the threshold, not below the floor (from the reversion year the limit is flat,
with no phasedown); married filing separately uses half the threshold and half of the reduced
limit (IRC 164(b)(6)(B), (b)(7)(B)(i)). The limit only matters when the taxes exceed the floor,
so its value is read (and a null blocks the run) only then. The federal tax core then
keeps the larger of standard and itemized.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.accounts.money import ZERO, Cents, cents
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.tax.common import Frozen, TraceEntry, need, show


class ItemizedFacts(Frozen):
    mortgage_interest: Cents = ZERO
    mortgage_average_balance: Cents = ZERO
    salt_taxes: Cents = ZERO  # state/local income tax + property tax paid in the year
    other: Cents = ZERO  # other Schedule A amounts entered by the user


class ItemizedResult(Frozen):
    interest_deductible: Decimal
    salt_limit: Decimal | None
    salt_deductible: Decimal
    total: Decimal
    trace: TraceEntry


def itemized_deductions(
    facts: ItemizedFacts, magi: Decimal, status: FilingStatus, rules: TaxRules
) -> ItemizedResult:
    year = rules.tax_year
    it = rules.federal.itemized
    half = Decimal("0.5") if status is FilingStatus.MFS else Decimal(1)
    p = "federal.itemized"
    used: dict[str, str] = {}
    interest = facts.mortgage_interest
    if interest > 0:
        limit = (
            need(
                it.mortgage_acquisition_debt_limit,
                f"{p}.mortgage_acquisition_debt_limit",
                year,
                "mortgage interest deduction",
            )
            * half
        )
        used[f"{p}.mortgage_acquisition_debt_limit"] = show(limit)
        if facts.mortgage_average_balance > limit:
            interest = cents(interest * limit / facts.mortgage_average_balance)
    salt_limit: Decimal | None = None
    salt = facts.salt_taxes
    full_floor = need(it.salt.floor, f"{p}.salt.floor", year, "SALT deduction")
    floor = full_floor * half
    used[f"{p}.salt.floor"] = show(floor)
    if salt > floor:
        # 164(b)(7)(B): the full applicable limitation amount is reduced by the rate times MAGI
        # over the threshold (half the threshold for MFS), not below the full floor; 164(b)(6)(B)
        # then allows MFS half of the reduced amount.
        base = need(it.salt.limit, f"{p}.salt.limit", year, "SALT deduction")
        reverts = need(it.salt.reverts_in_year, f"{p}.salt.reverts_in_year", year, "SALT deduction")
        used[f"{p}.salt.limit"] = show(base)
        used[f"{p}.salt.reverts_in_year"] = str(reverts)
        applicable = base
        if year < reverts:
            threshold = (
                need(
                    it.salt.phasedown_threshold,
                    f"{p}.salt.phasedown_threshold",
                    year,
                    "SALT deduction",
                )
                * half
            )
            rate = need(it.salt.phasedown_rate, f"{p}.salt.phasedown_rate", year, "SALT deduction")
            used[f"{p}.salt.phasedown_threshold"] = show(threshold)
            used[f"{p}.salt.phasedown_rate"] = show(rate)
            applicable = max(base - max(magi - threshold, ZERO) * rate, full_floor)
        salt_limit = cents(applicable * half)
        salt = min(salt, salt_limit)
    total = interest + salt + facts.other
    return ItemizedResult(
        interest_deductible=interest,
        salt_limit=salt_limit,
        salt_deductible=salt,
        total=total,
        trace=TraceEntry(
            step="itemized",
            description="Schedule A: mortgage interest (acquisition-debt limit, average-balance "
            "method) + state and local taxes (limited) + other; used only if larger than the "
            "standard deduction",
            rules=used,
            lines={
                "mortgage_interest_paid": facts.mortgage_interest,
                "average_balance": facts.mortgage_average_balance,
                "interest_deductible": interest,
                "salt_paid": facts.salt_taxes,
                "salt_deductible": salt,
                "other": facts.other,
                "itemized_total": total,
                "magi": magi,
            },
        ),
    )


__all__ = ["ItemizedFacts", "ItemizedResult", "itemized_deductions"]
