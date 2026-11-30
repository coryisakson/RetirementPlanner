"""Property tests for the cliffs: monotone in MAGI, headroom never negative."""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from planner_engine.cliffs import (
    AcaInput,
    AcaMember,
    MedicaidInput,
    MedicaidPerson,
    irmaa_headroom,
    medicaid_eligibility,
    poverty_line,
    premium_tax_credit,
    tier_for,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
RULES = load_rules_file(ROOT / "rules" / "2026.yaml")
STATUSES = st.sampled_from([FilingStatus.SINGLE, FilingStatus.MFJ])
MAGI = st.integers(min_value=0, max_value=2_000_000)


def _credit(rules: TaxRules, magi: int, size: int, slcsp: int, cliff: bool | None) -> Decimal:
    return premium_tax_credit(
        AcaInput(
            tax_year=2026,
            household_income=D(magi),
            household_size=size,
            filing_status=FilingStatus.MFJ,
            members=(AcaMember(owner="taxpayer", slcsp_annual=D(slcsp)),),
            subsidy_cliff=cliff,
        ),
        rules,
    ).credit


@settings(max_examples=200, deadline=None)
@given(STATUSES, MAGI, MAGI)
def test_irmaa_tier_non_decreasing(status: FilingStatus, a: int, b: int) -> None:
    lo, hi = sorted((a, b))
    tiers = getattr(
        RULES.irmaa.tiers.value, "joint" if status is FilingStatus.MFJ else "individual"
    )
    assert tier_for(tiers, D(lo)) <= tier_for(tiers, D(hi))


@settings(max_examples=200, deadline=None)
@given(
    st.integers(min_value=1, max_value=8),
    st.integers(min_value=1000, max_value=60000),
    st.sampled_from([None, False]),
    st.integers(min_value=0, max_value=400_000),
    st.integers(min_value=0, max_value=400_000),
)
def test_aca_credit_non_increasing(
    size: int, slcsp: int, cliff: bool | None, a: int, b: int
) -> None:
    # From 100% FPL up (below it there is no credit at all, by rule).
    fpl = poverty_line(
        RULES.aca.poverty_guidelines_used, "contiguous_48_and_dc", size, 2026, "test"
    )
    lo, hi = sorted((a + int(fpl), b + int(fpl)))
    assert _credit(RULES, lo, size, slcsp, cliff) >= _credit(RULES, hi, size, slcsp, cliff)


@settings(max_examples=200, deadline=None)
@given(STATUSES, MAGI, st.integers(min_value=0, max_value=50_000))
def test_irmaa_headroom_non_negative(status: FilingStatus, magi: int, margin: int) -> None:
    room = irmaa_headroom(RULES, status, D(magi), D(margin))
    if room.headroom is not None:
        assert room.headroom >= 0
        assert room.threshold is not None and room.magi + room.headroom == room.threshold
    assert room.over_by is None  # IRMAA always measures to the next tier up


@settings(max_examples=200, deadline=None)
@given(st.integers(min_value=1, max_value=10), MAGI, st.integers(min_value=1000, max_value=40000))
def test_aca_headroom_non_negative(size: int, magi: int, slcsp: int) -> None:
    r = premium_tax_credit(
        AcaInput(
            tax_year=2026,
            household_income=D(magi),
            household_size=size,
            filing_status=FilingStatus.MFJ,
            members=(AcaMember(owner="taxpayer", slcsp_annual=D(slcsp)),),
        ),
        RULES,
    )
    assert r.headroom is not None
    assert (r.headroom.headroom is None) == (r.status == "over_cliff")
    if r.headroom.headroom is not None:
        assert r.headroom.headroom >= 0
    assert r.credit >= 0 and r.cliff_loss >= 0


@settings(max_examples=200, deadline=None)
@given(st.integers(min_value=1, max_value=10), MAGI)
def test_medicaid_headroom_non_negative(size: int, magi: int) -> None:
    r = medicaid_eligibility(
        MedicaidInput(
            tax_year=2026,
            household_income=D(magi),
            household_size=size,
            expansion_state=True,
            people=(MedicaidPerson(owner="taxpayer", age=50, on_medicare=False),),
        ),
        RULES,
    )
    assert r.headroom is not None
    assert (r.headroom.headroom is not None) == r.income_eligible
    if r.headroom.headroom is not None:
        assert r.headroom.headroom >= 0


@pytest.mark.parametrize("size", [1, 2, 9])
def test_poverty_line_sizes_over_eight(size: int) -> None:
    r = medicaid_eligibility(
        MedicaidInput(
            tax_year=2026,
            household_income=D(0),
            household_size=size,
            expansion_state=True,
            people=(MedicaidPerson(owner="taxpayer", age=50, on_medicare=False),),
        ),
        RULES,
    )
    # 2026 guidelines: 15,960 for one, 21,640 for two, 55,720 + 5,680 for each person past 8.
    assert r.poverty_line == {1: 15960, 2: 21640, 9: 55720 + 5680}[size]
