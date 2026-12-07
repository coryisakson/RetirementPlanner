"""Pin the 415(c) truncation of employer-plan contributions (synthetic balances only).

2026 limits (rules/2026.yaml, Notice 2025-67): 402(g) $24,500; 415(c) $72,000. Annual additions
other than catch-up are deferral + employer + after-tax, so the room for employer and after-tax
money is 72,000 - 24,500 = 47,500. The employer amount is paid first; after-tax takes what is
left; the excess is simply not contributed (it stays household cash, no error).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import (
    ContributionInput,
    Contributor,
    EmployerPlan,
    PlanFeatures,
    apply_contributions,
)
from planner_engine.accounts.contributions import ContributionRecord
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

D = Decimal
NOTE = "415(c) annual additions limit reached"


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")


def _apply(rules: TaxRules, **amounts: Decimal) -> tuple[EmployerPlan, ContributionRecord]:
    plan = EmployerPlan(id="k", features=PlanFeatures(allows_after_tax=True))
    accounts, (rec,) = apply_contributions(
        [plan],
        [ContributionInput(account_id="k", **amounts)],
        2026,
        {"taxpayer": Contributor(date(1980, 1, 1), D(300000))},
        FilingStatus.SINGLE,
        rules,
    )
    out = accounts[0]
    assert isinstance(out, EmployerPlan)
    return out, rec


def test_over_limit_employer_protected_after_tax_cut_first(rules: TaxRules) -> None:
    # room 47,500: employer 20,000 fits in full, after-tax gets 27,500 of the 40,000 asked.
    account, rec = _apply(rules, employee_deferral=D(24500), employer=D(20000), after_tax=D(40000))
    assert rec.employer_pre_tax == D(20000)
    assert rec.after_tax == D(27500)
    assert rec.accepted == D(24500 + 20000 + 27500)
    assert rec.excess == D(12500)
    assert NOTE in rec.trace.description
    assert account.after_tax_basis == D(27500)
    assert account.pre_tax == D(24500 + 20000)  # deferral + employer, 0% Roth election


def test_employer_alone_over_room_is_cut_not_dropped(rules: TaxRules) -> None:
    # employer asked 50,000 > room 47,500: capped at the room, after-tax gets nothing, no error.
    _, rec = _apply(rules, employee_deferral=D(24500), employer=D(50000), after_tax=D(5000))
    assert rec.employer_pre_tax == D(47500)
    assert rec.after_tax == D(0)
    assert rec.excess == D(2500 + 5000)
    assert NOTE in rec.trace.description


def test_under_limit_has_no_note(rules: TaxRules) -> None:
    _, rec = _apply(rules, employee_deferral=D(24500), employer=D(10000), after_tax=D(30000))
    assert rec.employer_pre_tax == D(10000) and rec.after_tax == D(30000)
    assert rec.excess == D(0)
    assert NOTE not in rec.trace.description


def test_exactly_at_limit_has_no_note(rules: TaxRules) -> None:
    _, rec = _apply(rules, employee_deferral=D(24500), employer=D(10000), after_tax=D(37500))
    assert rec.after_tax == D(37500) and rec.excess == D(0)
    assert NOTE not in rec.trace.description
