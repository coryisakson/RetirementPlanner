"""SALT limit (Schedule A line 5e): IRC 164(b)(6)-(7) as amended by P.L. 119-21 sec. 70120.

Statute read verbatim at https://www.law.cornell.edu/uscode/text/26/164 on 2026-12-05:
- (b)(7)(A) applicable limitation amount: 2025 $40,000; 2026 $40,400; 2027-2029 101 percent of
  the year before; after 2029 $10,000.
- (b)(7)(B)(i) before 2030 the amount is reduced by 30 percent of MAGI over the threshold (half
  the threshold for MFS); (ii) threshold 2025 $500,000, 2026 $505,000, then 101 percent of the
  year before; (iii) the reduction never takes the amount below $10,000.
- (b)(6)(B) MFS may deduct half the applicable limitation amount.
Schedule A (2025) instructions: "limited to $40,000 ($20,000 if married filing separately)",
"will not be reduced below $10,000 ($5,000 if married filing separately)".
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.rules import FilingStatus, RulesBlockedError, TaxRules, load_rules_file
from planner_engine.rules.projection import project_rules, salt_schedule
from planner_engine.tax.itemized import ItemizedFacts, itemized_deductions

D = Decimal
S = FilingStatus
RULES_2026 = Path(__file__).resolve().parents[1] / "rules" / "2026.yaml"


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(RULES_2026)


def salt_cap(rules: TaxRules, magi: int | str, status: S = S.SINGLE) -> Decimal | None:
    facts = ItemizedFacts(salt_taxes=D(50000))
    return itemized_deductions(facts, D(magi), status, rules).salt_limit


# --- schedule by year -----------------------------------------------------------------------------


def test_schedule_from_2025_reproduces_the_statutory_2026_amounts() -> None:
    # Starting from the 2025 amounts, one year at 101% gives the 2026 figures the statute states.
    args = (D(40000), D(500000), D("0.01"), 2030, D(10000), 2025)
    assert salt_schedule(*args, 2026) == (D("40400.00"), D("505000.00"))


@pytest.mark.parametrize(
    ("year", "limit", "threshold"),
    [
        (2027, "40804.00", "510050.00"),  # 40,400 x 1.01; 505,000 x 1.01
        (2028, "41212.04", "515150.50"),
        (2029, "41624.16", "520302.01"),  # 41,212.04 x 1.01 = 41,624.1604; 520,302.005 half-up
        (2030, "10000", "525505.03"),  # (A)(iv) flat $10,000 (threshold no longer used)
        (2040, "10000", None),
    ],
)
def test_projected_years_follow_the_statute_not_inflation(
    rules: TaxRules, year: int, limit: str, threshold: str | None
) -> None:
    salt = project_rules(rules, year, D("0.05")).federal.itemized.salt
    assert salt.limit.value == D(limit)
    assert salt.limit.projected_from == 2026
    if threshold is not None:
        assert salt.phasedown_threshold.value == D(threshold)
    assert salt.floor.value == D(10000) and salt.phasedown_rate.value == D("0.30")


def test_cap_by_year(rules: TaxRules) -> None:
    assert salt_cap(rules, 100000) == D(40400)
    assert salt_cap(project_rules(rules, 2027, D("0.03")), 100000) == D("40804.00")
    assert salt_cap(project_rules(rules, 2029, D("0.03")), 100000) == D("41624.16")
    r2030 = project_rules(rules, 2030, D("0.03"))
    assert salt_cap(r2030, 100000) == D(10000)
    assert salt_cap(r2030, 100000, S.MFS) == D(5000)
    # From 2030 there is no phasedown: the threshold is not read.
    trace = itemized_deductions(ItemizedFacts(salt_taxes=D(50000)), D(2000000), S.MFJ, r2030).trace
    assert "federal.itemized.salt.phasedown_threshold" not in trace.rules
    assert trace.rules["federal.itemized.salt.limit"] == "10000"


# --- phasedown (2026) -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("magi", "expected"),
    [
        (504999, "40400"),  # threshold - 1
        (505000, "40400"),  # threshold
        (505001, "40399.70"),  # threshold + 1: 40,400 - 0.30
        (560000, "23900"),  # 40,400 - 0.30 x 55,000
        (606333, "10000.10"),  # 40,400 - 0.30 x 101,333 (just above the floor)
        (606334, "10000"),  # 9,999.80 -> floor
        (2000000, "10000"),
    ],
)
def test_phasedown_and_floor(rules: TaxRules, magi: int, expected: str) -> None:
    assert salt_cap(rules, magi) == D(expected)
    assert salt_cap(rules, magi, S.MFJ) == D(expected)  # same threshold and limit as single


@pytest.mark.parametrize(
    ("magi", "expected"),
    [
        (252499, "20200"),  # half threshold - 1: half of 40,400
        (252500, "20200"),
        (252501, "20199.85"),  # half of (40,400 - 0.30)
        (262500, "18700"),  # half of (40,400 - 0.30 x 10,000) = half of 37,400
        (2000000, "5000"),  # half of the $10,000 floor
    ],
)
def test_mfs_gets_half_of_the_reduced_limit(rules: TaxRules, magi: int, expected: str) -> None:
    # 164(b)(7)(B)(i) halves the threshold, not the 30% rate; 164(b)(6)(B) then halves the
    # reduced amount (Schedule A line 5e worksheet: line 10 is half of line 9 for MFS).
    assert salt_cap(rules, magi, S.MFS) == D(expected)


def test_taxes_at_or_below_the_floor_do_not_read_the_limit(rules: TaxRules) -> None:
    salt = rules.federal.itemized.salt
    null = salt.limit.model_copy(update={"value": None, "todo": "TODO(verify) fixture"})
    blocked = rules.model_copy(
        update={
            "federal": rules.federal.model_copy(
                update={
                    "itemized": rules.federal.itemized.model_copy(
                        update={"salt": salt.model_copy(update={"limit": null})}
                    )
                }
            )
        }
    )
    r = itemized_deductions(ItemizedFacts(salt_taxes=D(10000)), D(900000), S.SINGLE, blocked)
    assert r.salt_limit is None and r.salt_deductible == D(10000)
    with pytest.raises(RulesBlockedError, match=r"federal\.itemized\.salt\.limit"):
        itemized_deductions(ItemizedFacts(salt_taxes=D(10001)), D(1), S.SINGLE, blocked)


def test_hand_calculated_itemized_deduction(rules: TaxRules) -> None:
    """MFJ, 2026, MAGI $560,000.
    Mortgage interest $54,000 on an average balance of $900,000: the $750,000 acquisition-debt
    limit allows 54,000 x 750,000 / 900,000 = $45,000 (Pub. 936 average-balance method).
    State and local taxes: property tax $8,000 + state income tax $25,000 = $33,000.
    SALT limit: 40,400 - 0.30 x (560,000 - 505,000) = 40,400 - 16,500 = $23,900 (> $10,000 floor),
    so $23,900 is deductible.
    Schedule A total: 45,000 + 23,900 = $68,900."""
    facts = ItemizedFacts(
        mortgage_interest=D(54000),
        mortgage_average_balance=D(900000),
        salt_taxes=D(8000) + D(25000),
    )
    r = itemized_deductions(facts, D(560000), S.MFJ, rules)
    assert r.interest_deductible == D(45000)
    assert r.salt_limit == D(23900)
    assert r.salt_deductible == D(23900)
    assert r.total == D(68900)
    assert r.trace.rules["federal.itemized.salt.limit"] == "40400"
