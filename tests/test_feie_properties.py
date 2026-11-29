"""Property tests for Form 2555 and its effect on federal tax (hypothesis).

Documented exception to "FEIE never raises tax": none found for the modelled items. Electing the
exclusion can still cost a real household money through items this engine does not model (lost
foreign tax credit on excluded income, the additional child tax credit and EIC, which are barred
when an exclusion is claimed); those are flagged in the trace instead.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path
from typing import Any

from hypothesis import given, settings
from hypothesis import strategies as st

from planner_engine.rules import FilingStatus, load_rules_file
from planner_engine.tax import (
    Form2555Input,
    Person,
    QualifyingTest,
    TaxInput,
    compute_federal_tax,
    form_2555,
)

RULES = load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")
D = Decimal
MAX_EXCLUSION = RULES.federal.feie.max_exclusion.value
assert MAX_EXCLUSION is not None
LOCATIONS = [None] + [row.id for row in RULES.federal.feie.housing_limits.locations]

money = st.integers(min_value=0, max_value=400_000).map(D)
small = st.one_of(st.just(D(0)), st.integers(min_value=0, max_value=60_000).map(D))


@st.composite
def foreign_facts(draw: st.DrawFn, owner: str = "taxpayer") -> Form2555Input:
    wages = draw(st.one_of(st.just(D(0)), money))
    se = draw(st.one_of(st.just(D(0)), money))
    return Form2555Input(
        owner=owner,  # type: ignore[arg-type]
        test=QualifyingTest.PHYSICAL_PRESENCE,
        physical_presence_full_days=draw(st.integers(min_value=330, max_value=365)),
        qualifying_days=draw(st.integers(min_value=1, max_value=365)),
        foreign_wages=wages,
        foreign_self_employment_income=se,
        employer_provided_amounts=draw(
            st.one_of(st.none(), st.integers(min_value=0, max_value=int(wages)).map(D))
        ),
        housing_expenses=draw(st.one_of(st.just(D(0)), st.integers(0, 90_000).map(D))),
        housing_location=draw(st.sampled_from(LOCATIONS)),
    )


@settings(max_examples=400, deadline=None)
@given(foreign_facts())
def test_exclusion_within_earned_income_and_prorated_limit(f: Form2555Input) -> None:
    r = form_2555(f, RULES)
    earned = f.foreign_earned_income
    prorated = MAX_EXCLUSION * r.lines["39"]
    assert 0 <= r.foreign_earned_income_exclusion <= min(earned, prorated)
    assert 0 <= r.housing_exclusion <= earned
    assert r.lines["43"] + r.housing_deduction <= earned  # exclusions + deduction <= line 27


@settings(max_examples=300, deadline=None)
@given(foreign_facts(), st.integers(min_value=1, max_value=364), st.integers(1, 364))
def test_more_qualifying_days_never_lowers_the_exclusion(f: Form2555Input, a: int, b: int) -> None:
    lo, hi = sorted((a, b))
    hi = min(hi + 1, 365)

    def run(days: int, housing: bool) -> tuple[Decimal, Decimal]:
        r = form_2555(
            f.model_copy(update={"qualifying_days": days, "elect_housing": housing}), RULES
        )
        return r.foreign_earned_income_exclusion, r.lines["43"]

    # Without housing the exclusion (line 42) itself is monotonic. With housing, more days raise the
    # base amount (lowering the housing exclusion and so raising line 41) and the housing limit
    # (which can raise the housing exclusion and so lower line 41); the total exclusion (line 43)
    # is monotonic either way.
    assert run(hi, False)[0] >= run(lo, False)[0]
    assert run(hi, True)[1] >= run(lo, True)[1]


@st.composite
def foreign_households(draw: st.DrawFn) -> tuple[TaxInput, TaxInput]:
    status = draw(st.sampled_from([FilingStatus.SINGLE, FilingStatus.MFJ, FilingStatus.HOH]))
    joint = status is FilingStatus.MFJ
    forms = [draw(foreign_facts())]
    if joint and draw(st.booleans()):
        forms.append(draw(foreign_facts(owner="spouse")))
    us_wages = draw(small)
    dividends = draw(small)
    fields: dict[str, Any] = {
        "filing_status": status,
        "taxpayer": Person(age=draw(st.integers(min_value=25, max_value=80))),
        "spouse": Person(age=draw(st.integers(min_value=25, max_value=80))) if joint else None,
        "wages": us_wages + sum(f.foreign_wages for f in forms),
        "self_employment_income": sum(f.foreign_self_employment_income for f in forms),
        "taxable_interest": draw(small),
        "ordinary_dividends": dividends,
        "qualified_dividends": draw(st.integers(min_value=0, max_value=int(dividends)).map(D)),
        "long_term_capital_gain": draw(st.integers(min_value=-10_000, max_value=200_000).map(D)),
        "retirement_distributions": draw(small),
        "social_security_benefits": draw(small),
        "adjustments": draw(st.integers(min_value=0, max_value=10_000).map(D)),
        "itemized_deductions": draw(st.one_of(st.none(), small)),
    }
    elected = TaxInput(**fields, foreign_earned_income=tuple(forms))
    not_elected = TaxInput(
        **fields,
        foreign_earned_income=tuple(
            f.model_copy(update={"elect_exclusion": False, "elect_housing": False}) for f in forms
        ),
    )
    return elected, not_elected


@settings(max_examples=400, deadline=None)
@given(foreign_households())
def test_electing_feie_never_increases_federal_tax(pair: tuple[TaxInput, TaxInput]) -> None:
    elected, not_elected = pair
    with_feie = compute_federal_tax(elected, RULES)
    without = compute_federal_tax(not_elected, RULES)
    assert without.foreign_exclusion == 0 and without.housing_deduction == 0
    assert with_feie.total_tax <= without.total_tax
