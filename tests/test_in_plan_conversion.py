"""In-plan Roth conversion of after-tax 401(k) money (mega-backdoor), only where the plan's
`allows_in_plan_roth_conversion` feature is ticked.

Hand calculation (2026 rules, single, 62, no wages): after-tax basis 40,000 + earnings 30,000.
Basis converts tax-free; the 30,000 of earnings is ordinary income (IRC 402A(c)(4)). Taxable income
30,000 - 16,100 standard deduction = 13,900; Tax Table row 13,900-13,950, midpoint 13,925:
1,240 + 12% x (13,925 - 12,400) = 1,423.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import CashAccount, EmployerPlan
from planner_engine.accounts.models import PlanFeatures
from planner_engine.markets.returns import FixedReturns
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.step import Household, PersonYear, YearInput, YearResult, step_year

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
BORN_62 = date(1964, 6, 1)


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def _run(rules: TaxRules, *, convert: bool) -> YearResult:
    plan = EmployerPlan(
        id="k",
        after_tax_basis=D(40000),
        after_tax_earnings=D(30000),
        features=PlanFeatures(allows_after_tax=True, allows_in_plan_roth_conversion=convert),
    )
    return step_year(
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.SINGLE, taxpayer=PersonYear(birth_date=BORN_62)
            ),
            accounts=(plan, CashAccount(id="cash", balance=D(50000))),
            spending=D(0),
        ),
        rules,
        FixedReturns(),
    )


def test_conversion_moves_basis_and_earnings_and_taxes_earnings(rules: TaxRules) -> None:
    res = _run(rules, convert=True)
    k = next(a for a in res.accounts if a.id == "k")
    assert isinstance(k, EmployerPlan)
    assert (k.after_tax_basis, k.after_tax_earnings) == (D(0), D(0))
    assert (k.roth_contributions, k.roth_earnings) == (D(40000), D(30000))
    assert k.roth_first_contribution_year == 2026
    assert k.rmd_base == 0 and k.total == D(70000)
    assert res.tax.taxable_income == D(13900) and res.tax.total_tax == D(1423)
    assert res.tax.additional_tax_on_early_distributions == 0  # conversions are exempt
    rec = next(w for w in res.withdrawals if w.purpose == "conversion")
    assert (rec.amount, rec.ordinary_income) == (D(70000), D(30000))
    entry = next(t for t in res.trace if t.step == "roth_conversion_k")
    assert entry.lines["requested"] == entry.lines["accepted"] == D(70000)
    assert entry.lines["basis"] == D(40000) and entry.lines["earnings_taxed"] == D(30000)


def test_unticked_plan_is_untouched(rules: TaxRules) -> None:
    res = _run(rules, convert=False)
    k = next(a for a in res.accounts if a.id == "k")
    assert isinstance(k, EmployerPlan)
    assert (k.after_tax_basis, k.after_tax_earnings) == (D(40000), D(30000))
    assert k.roth_total == 0 and k.rmd_base == D(70000)
    assert res.tax.total_tax == 0
    assert not any(w.purpose == "conversion" for w in res.withdrawals)
    assert not any(t.step.startswith("roth_conversion") for t in res.trace)
