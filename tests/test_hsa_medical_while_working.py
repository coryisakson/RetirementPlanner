"""Cap on the medical expenses an HSA pays while its owner is still working.

Synthetic households only. Returns are zero so every balance change is a contribution or a
withdrawal. Medical expenses are $6,000 a year; the taxpayer retires 2028-07-01, so the share of
2028 worked is (6 months + 0 days) / 12 = 1/2 (`_work_fraction`). The retirement-year cap is
medical - (medical - cap) * fraction = 6000 - 4000 * 1/2 = 4000 for a $2,000 cap.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import ValidationError

from planner_engine.accounts import CashAccount, Hsa, TraditionalIra
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
    YearRow,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
RETIRE = date(2028, 7, 1)
ZERO, AMOUNT, MEDICAL = D(0), D(1000), D(6000)


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _hsa(
    id: str = "hsa",
    owner: str = "taxpayer",
    cap: Decimal | None = None,
    amount: Decimal = AMOUNT,
    **contrib: object,
) -> AccountPlan:
    return AccountPlan(
        account=Hsa(id=id, owner=owner, balance=D(20000)),
        asset_mix={"bonds": D(1)},
        contributions=ContributionPlan(
            amount=amount,
            indexed=False,
            hsa_medical_while_working=cap,
            **contrib,  # type: ignore[arg-type]
        ),
    )


def _scenario(
    *hsas: AccountPlan,
    medical: Decimal = MEDICAL,
    inflation: Decimal = ZERO,
    indexed: bool = False,
    end_year: int = 2030,
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=end_year,
        filing_status=FilingStatus.MFJ,
        taxpayer=PersonPlan(birth_date=date(1970, 6, 1), wages=D(90000), retirement_date=RETIRE),
        spouse=PersonPlan(
            birth_date=date(1971, 6, 1), wages=D(30000), retirement_date=date(2031, 1, 1)
        ),
        accounts=(*hsas, AccountPlan(account=CashAccount(id="cash", balance=D(400000)))),
        spending=SpendingPlan(annual=D(50000), indexed=indexed, medical_annual=medical),
        assumptions=Assumptions(
            inflation=inflation,
            returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
        ),
    )


def _row(res: object, year: int) -> YearRow:
    return next(r for r in res.rows if r.year == year)  # type: ignore[attr-defined]


def _drawn(row: YearRow, account: str = "hsa") -> Decimal:
    return sum(
        (w.amount for w in row.withdrawals if w.account_id == account and w.purpose == "medical"),
        D(0),
    )


def test_no_field_means_the_hsa_pays_all_medical(rules: list[TaxRules]) -> None:
    """Baseline: $20,000 + $1,000 contribution - $6,000 medical = $15,000 after 2026."""
    res = project(_scenario(_hsa()), rules)
    assert _drawn(_row(res, 2026)) == D(6000)
    assert _row(res, 2026).end_balances["hsa"] == D(15000)
    assert _drawn(_row(res, 2028)) == D(6000)
    explicit = project(_scenario(_hsa(cap=None)), rules)
    assert explicit.model_dump_json() == res.model_dump_json()


def test_cap_while_working_leaves_the_rest_to_income(rules: list[TaxRules]) -> None:
    base = project(_scenario(_hsa()), rules)
    res = project(_scenario(_hsa(cap=D(2000))), rules)
    for year in (2026, 2027):
        row, was = _row(res, year), _row(base, year)
        assert _drawn(row) == D(2000)
        assert row.spending == was.spending == D(56000)
        # the other $4,000 is paid from income: that much less leftover spent, same tax
        assert was.leftover_spent - row.leftover_spent == D(4000)
        assert row.federal_tax == was.federal_tax
        assert row.end_balances["hsa"] == was.end_balances["hsa"] + D(4000) * (year - 2025)
    assert _row(res, 2027).end_balances["hsa"] == D(20000 + 2 * 1000 - 2 * 2000)
    note = next(t for t in _row(res, 2026).trace if t.step == "hsa_medical_cap_hsa")
    assert note.lines["medical"] == D(6000)
    assert note.lines["paid_by_hsa"] == D(2000)
    assert note.lines["paid_from_income"] == D(4000)
    assert "plan input" in note.description


def test_cap_zero_hsa_pays_nothing_while_working(rules: list[TaxRules]) -> None:
    res = project(_scenario(_hsa(cap=D(0))), rules)
    assert _drawn(_row(res, 2026)) == 0 and _drawn(_row(res, 2027)) == 0
    assert _row(res, 2027).end_balances["hsa"] == D(22000)


def test_retirement_year_is_pro_rata_and_after_retirement_uncapped(rules: list[TaxRules]) -> None:
    res = project(_scenario(_hsa(cap=D(2000))), rules)
    assert _drawn(_row(res, 2028)) == D(4000)  # 6000 - (6000 - 2000) * 1/2
    assert _drawn(_row(res, 2029)) == D(6000)  # owner retired: as before
    assert _drawn(_row(res, 2030)) == D(6000)


def test_cap_applies_with_zero_contribution_and_after_contribution_end(
    rules: list[TaxRules],
) -> None:
    zero = project(_scenario(_hsa(cap=D(2000), amount=D(0))), rules)
    assert _drawn(_row(zero, 2026)) == D(2000)
    ended = project(_scenario(_hsa(cap=D(2000), end_year=2026)), rules)
    assert _drawn(_row(ended, 2027)) == D(2000)
    not_while = project(_scenario(_hsa(cap=D(2000), while_working=False)), rules)
    assert _drawn(_row(not_while, 2027)) == D(2000)
    assert _drawn(_row(not_while, 2029)) == D(6000)


def test_cap_is_indexed_with_the_spending_index(rules: list[TaxRules]) -> None:
    res = project(_scenario(_hsa(cap=D(2000)), inflation=D("0.03"), indexed=True), rules)
    # medical 6000 * 1.03 = 6180; cap 2000 * 1.03 = 2060
    assert _drawn(_row(res, 2027)) == D(2060)
    unindexed = project(_scenario(_hsa(cap=D(2000)), inflation=D("0.03"), indexed=False), rules)
    assert _drawn(_row(unindexed, 2027)) == D(2000)


def test_two_hsas_each_pay_up_to_their_own_cap(rules: list[TaxRules]) -> None:
    both = project(
        _scenario(_hsa("h1", cap=D(1000)), _hsa("h2", owner="spouse", cap=D(3000))), rules
    )
    assert _drawn(_row(both, 2026), "h1") == D(1000)
    assert _drawn(_row(both, 2026), "h2") == D(3000)
    mixed = project(_scenario(_hsa("h1", cap=D(1000)), _hsa("h2", owner="spouse")), rules)
    assert _drawn(_row(mixed, 2026), "h1") == D(1000)
    assert _drawn(_row(mixed, 2026), "h2") == D(5000)  # None: uncapped, pays the rest


def _invalid(match: str, **kw: object) -> None:
    with pytest.raises(ValidationError, match=match):
        _scenario(*kw.pop("hsas"), **kw)  # type: ignore[arg-type]


def test_validation() -> None:
    _invalid("cannot exceed the household's medical expenses", hsas=(_hsa(cap=D(6001)),))
    _invalid(
        "cannot exceed the household's medical expenses",
        hsas=(_hsa("h1", cap=D(4000)), _hsa("h2", owner="spouse", cap=D(2001))),
    )
    with pytest.raises(ValidationError, match="hsa_medical_while_working"):
        _hsa(cap=D(-1))  # Cents: 0 or more
    _invalid("hsa_medical_while_working", hsas=(_hsa(cap=D(1)),), medical=D(0))
    _scenario(_hsa(cap=D(0)), medical=D(0))  # zero is fine with no medical expenses
    _scenario(_hsa(cap=D(6000)))  # the whole medical amount is allowed
    with pytest.raises(ValidationError, match=r"only an HSA"):
        Scenario(
            start_year=2026,
            filing_status=FilingStatus.SINGLE,
            taxpayer=PersonPlan(birth_date=date(1970, 6, 1)),
            accounts=(
                AccountPlan(
                    account=TraditionalIra(id="ira", balance=D(1000)),
                    asset_mix={"bonds": D(1)},
                    contributions=ContributionPlan(hsa_medical_while_working=D(10)),
                ),
            ),
            spending=SpendingPlan(annual=D(1000), medical_annual=D(100)),
        )
