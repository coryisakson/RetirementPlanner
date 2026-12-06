"""HSA wiring: medical expenses, coverage tier limits, the Medicare stop and the whole path.

Limits are the 2026 rules (Rev. Proc. 2025-19 values in rules/2026.yaml): self-only $4,400, family
$8,750, age-55 catch-up $1,000 (IRC 223(b)(2), (b)(3)). Returns and inflation are zero so every
balance change is a contribution or a withdrawal and the limits stay at their 2026 values.
Enrollment in Medicare ends HSA contribution eligibility (IRC 223(b)(7); Pub. 969).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Literal

import pytest

from planner_engine.accounts import CashAccount, Hsa
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    PersonPlan,
    ProjectionResult,
    Scenario,
    SpendingPlan,
    YearRow,
    project,
)
from planner_engine.projection.models import CoveragePeriod, HealthPlan
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.step import Household, PersonYear, YearInput

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
ZERO, HSA_3000, SPEND_50000 = D(0), D(3000), D(50000)
BORN_1970 = date(1970, 6, 1)  # 56 in 2026: past the age-55 catch-up
ZERO_GROWTH = Assumptions(
    inflation=D(0), returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
)


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _scenario(
    *,
    birth: date = BORN_1970,
    wages: Decimal = ZERO,
    end_year: int = 2026,
    hsa_balance: Decimal = HSA_3000,
    contribution: Decimal = ZERO,
    coverage: Literal["self_only", "family"] = "self_only",
    medical: Decimal = ZERO,
    spending: Decimal = SPEND_50000,
    periods: tuple[CoveragePeriod, ...] = (),
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=end_year,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=birth,
            wages=wages,
            retirement_date=date(2040, 1, 1) if wages else None,
        ),
        accounts=(
            AccountPlan(
                account=Hsa(id="hsa", balance=hsa_balance),
                asset_mix={"bonds": D(1)},
                contributions=ContributionPlan(
                    amount=contribution, hsa_coverage=coverage, indexed=False
                )
                if contribution
                else None,
            ),
            AccountPlan(account=CashAccount(id="cash", balance=D(400000))),
        ),
        spending=SpendingPlan(annual=spending, indexed=False, medical_annual=medical),
        assumptions=ZERO_GROWTH,
        health=HealthPlan(coverage=periods),
    )


def _row(res: ProjectionResult, year: int) -> YearRow:
    return next(r for r in res.rows if r.year == year)


def _accepted(res: ProjectionResult, year: int) -> Decimal:
    entry = next(t for t in _row(res, year).trace if t.step == "contribution_hsa")
    return entry.lines["accepted"]


def _trace(res: ProjectionResult, year: int, step: str) -> str:
    return next(t.description for t in _row(res, year).trace if t.step == step)


def _drawn(row: YearRow, account: str, purpose: str) -> Decimal:
    return sum(
        (w.amount for w in row.withdrawals if w.account_id == account and w.purpose == purpose),
        D(0),
    )


# --- medical expenses -----------------------------------------------------------------------------


def test_hsa_pays_medical_first_tax_free_and_cash_funds_the_excess(rules: list[TaxRules]) -> None:
    """Spending $50,000 plus medical $5,000 = $55,000. The $3,000 HSA pays $3,000 of the medical
    bill (IRC 223(f)(1): tax-free); the other $52,000 comes from cash. Year two the HSA is empty
    and cash pays all $55,000. No income, so no tax."""
    res = project(_scenario(medical=D(5000), end_year=2027), rules)
    y1, y2 = _row(res, 2026), _row(res, 2027)
    assert y1.spending == D(55000) and y2.spending == D(55000)
    assert _drawn(y1, "hsa", "medical") == D(3000)
    assert next(w for w in y1.withdrawals if w.account_id == "hsa").taxable == 0
    assert _drawn(y1, "cash", "spending") == D(52000)
    assert y1.end_balances["hsa"] == 0 and y1.federal_tax == 0 and y1.agi == 0
    assert _drawn(y2, "hsa", "medical") == 0 and _drawn(y2, "cash", "spending") == D(55000)
    spending = next(t for t in y1.trace if t.step == "spending")
    assert spending.lines["medical_expenses"] == D(5000)


def test_default_medical_expenses_change_nothing(rules: list[TaxRules]) -> None:
    """With none entered the spending trace carries no medical line and the HSA is untouched."""
    res = project(_scenario(), rules)
    y1 = _row(res, 2026)
    assert y1.spending == D(50000) and y1.end_balances["hsa"] == D(3000)
    spending = next(t for t in y1.trace if t.step == "spending")
    assert "medical_expenses" not in spending.lines


def test_medical_expenses_cannot_exceed_spending() -> None:
    """The step's contract: medical is part of spending, so it cannot be more than spending."""
    with pytest.raises(ValueError, match="cannot exceed"):
        YearInput(
            year=2026,
            household=Household(
                filing_status=FilingStatus.SINGLE,
                taxpayer=PersonYear(birth_date=date(1964, 6, 1)),
            ),
            accounts=(),
            spending=D(1000),
            medical_expenses=D(1001),
        )


# --- coverage tier and catch-up -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("coverage", "birth", "expected"),
    [
        ("self_only", date(1980, 6, 1), D(4400)),
        ("family", date(1980, 6, 1), D(8750)),
        ("self_only", date(1970, 6, 1), D(5400)),  # 56 in 2026: + $1,000 catch-up
        ("family", date(1970, 6, 1), D(9750)),
    ],
)
def test_limit_by_tier_and_age_55_catch_up(
    rules: list[TaxRules], coverage: Literal["self_only", "family"], birth: date, expected: Decimal
) -> None:
    res = project(
        _scenario(birth=birth, wages=D(150000), contribution=D(20000), coverage=coverage), rules
    )
    assert _accepted(res, 2026) == expected
    assert "over the limit not contributed" in _trace(res, 2026, "contribution_hsa")


# --- Medicare stop --------------------------------------------------------------------------------


def _medicare(start: int) -> tuple[CoveragePeriod, ...]:
    return (CoveragePeriod(person="taxpayer", kind="medicare", start_year=start),)


def test_contributions_stop_in_the_medicare_years(rules: list[TaxRules]) -> None:
    scenario = _scenario(
        wages=D(150000),
        contribution=D(3000),
        end_year=2028,
        periods=_medicare(2027),
    )
    res = project(scenario, rules)
    assert _accepted(res, 2026) == D(3000)
    for year in (2027, 2028):
        assert _accepted(res, year) == 0
        text = _trace(res, year, "contribution_hsa")
        assert f"{year}: contributions stopped" in text and "IRC 223(b)(7)" in text
    assert _row(res, 2028).end_balances["hsa"] == D(6000)  # only 2026's deposit ($3,000 + $3,000)


def test_no_medicare_period_means_no_stop(rules: list[TaxRules]) -> None:
    res = project(_scenario(wages=D(150000), contribution=D(3000), end_year=2028), rules)
    assert [_accepted(res, y) for y in (2026, 2027, 2028)] == [D(3000)] * 3


# --- the whole path -------------------------------------------------------------------------------


def test_family_hsa_with_medical_and_medicare_end_to_end(rules: list[TaxRules]) -> None:
    """Age 56 (2026), wages $150,000, family tier, $12,000 a year requested, medical $4,000 a year,
    Medicare from 2028. The limit is $8,750 + $1,000 = $9,750 (the $2,250 excess is not deposited);
    it is a Schedule 1 adjustment, so AGI is $9,750 lower than the same plan with no HSA deposit;
    the HSA pays the $4,000 medical bill tax-free; deposits stop in 2028."""
    with_hsa = _scenario(
        wages=D(150000),
        end_year=2028,
        contribution=D(12000),
        coverage="family",
        medical=D(4000),
        hsa_balance=D(10000),
        periods=_medicare(2028),
    )
    without = with_hsa.model_copy(
        update={
            "accounts": (
                with_hsa.accounts[0].model_copy(update={"contributions": None}),
                with_hsa.accounts[1],
            )
        }
    )
    res, base = project(with_hsa, rules), project(without, rules)

    assert _accepted(res, 2026) == _accepted(res, 2027) == D(9750)
    assert _accepted(res, 2028) == 0
    assert "contributions stopped" in _trace(res, 2028, "contribution_hsa")

    # MAGI: the deposit is an above-the-line adjustment, not a second deduction.
    for year in (2026, 2027):
        assert base.rows[year - 2026].agi - _row(res, year).agi == D(9750)
    assert _row(res, 2028).agi == _row(base, 2028).agi

    # Medical-first, tax-free draw: the deposit cannot fund it (deposits come from the household),
    # so the HSA balance goes 10,000 + 9,750 - 4,000 = 15,750, then 21,500, then 17,500.
    for year in (2026, 2027, 2028):
        assert _drawn(_row(res, year), "hsa", "medical") == D(4000)
        assert all(w.taxable == 0 for w in _row(res, year).withdrawals if w.account_id == "hsa")
    assert [_row(res, y).end_balances["hsa"] for y in (2026, 2027, 2028)] == [
        D(15750),
        D(21500),
        D(17500),
    ]
