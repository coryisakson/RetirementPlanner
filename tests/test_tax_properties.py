"""Property tests for the federal tax core (hypothesis)."""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path
from typing import Any

from hypothesis import given, settings
from hypothesis import strategies as st

from planner_engine.rules import FilingStatus, load_rules_file
from planner_engine.tax import Person, TaxInput, compute_federal_tax, whole_dollars

RULES = load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")
D = Decimal
BRACKETS = RULES.federal.ordinary_brackets.value
assert BRACKETS is not None
TOP_RATE = max(b.rate for b in BRACKETS.single)

money = st.integers(min_value=0, max_value=600_000).map(D)
small = st.one_of(st.just(D(0)), st.integers(min_value=0, max_value=60_000).map(D))
person = st.builds(Person, age=st.integers(min_value=18, max_value=95), blind=st.booleans())


@st.composite
def households(draw: st.DrawFn) -> TaxInput:
    status = draw(st.sampled_from(list(FilingStatus)))
    wages = draw(st.one_of(st.just(D(0)), money))
    dividends = draw(small)
    fields: dict[str, Any] = {
        "filing_status": status,
        "taxpayer": draw(person),
        "spouse": draw(person) if status is FilingStatus.MFJ else None,
        "mfs_lived_with_spouse": status is FilingStatus.MFS and draw(st.booleans()),
        "wages": wages,
        "taxable_interest": draw(small),
        "tax_exempt_interest": draw(small),
        "ordinary_dividends": dividends,
        "qualified_dividends": draw(st.integers(min_value=0, max_value=int(dividends)).map(D)),
        "short_term_capital_gain": draw(st.integers(min_value=-40_000, max_value=60_000).map(D)),
        "long_term_capital_gain": draw(st.integers(min_value=-40_000, max_value=400_000).map(D)),
        "retirement_distributions": draw(small),
        "roth_conversions": draw(small),
        "social_security_benefits": draw(small),
        "adjustments": draw(st.integers(min_value=0, max_value=10_000).map(D)),
        "itemized_deductions": draw(st.one_of(st.none(), small)),
        "foreign_earned_income_exclusion": draw(
            st.integers(min_value=0, max_value=int(min(wages, D(132_900)))).map(D)
        ),
    }
    return TaxInput(**fields)


INCOME_FIELDS = [
    "wages",
    "taxable_interest",
    "tax_exempt_interest",
    "ordinary_dividends",
    "short_term_capital_gain",
    "long_term_capital_gain",
    "retirement_distributions",
    "roth_conversions",
    "social_security_benefits",
]


def _more(tax: TaxInput, field: str, delta: Decimal) -> TaxInput:
    update = {field: getattr(tax, field) + delta}
    if field == "ordinary_dividends" and tax.qualified_dividends:
        update["qualified_dividends"] = tax.qualified_dividends + delta  # stays <= ordinary
    return TaxInput.model_validate({**tax.model_dump(), **update})


@settings(max_examples=300, deadline=None)
@given(households(), st.sampled_from(INCOME_FIELDS), st.integers(min_value=1, max_value=50_000))
def test_tax_is_monotonic_in_income(tax: TaxInput, field: str, delta: int) -> None:
    before = compute_federal_tax(tax, RULES).total_tax
    after = compute_federal_tax(_more(tax, field, D(delta)), RULES).total_tax
    assert after >= before


@settings(max_examples=300, deadline=None)
@given(households(), st.sampled_from(["wages", "retirement_distributions", "roth_conversions"]))
def test_one_more_ordinary_dollar_never_cuts_tax_beyond_rounding(tax: TaxInput, field: str) -> None:
    before = compute_federal_tax(tax, RULES).total_tax
    after = compute_federal_tax(_more(tax, field, D(1)), RULES).total_tax
    assert after >= before - 1


@settings(max_examples=300, deadline=None)
@given(households())
def test_tax_never_negative_and_marginal_rate_in_range(tax: TaxInput) -> None:
    r = compute_federal_tax(tax, RULES)
    assert r.total_tax >= 0 and r.income_tax >= 0 and r.niit.tax >= 0
    assert D(0) <= r.marginal_ordinary_rate <= TOP_RATE == D("0.37")
    if r.marginal_preferential_rate is not None:
        assert D(0) <= r.marginal_preferential_rate <= D("0.20")
    assert r.taxable_income >= 0
    assert r.income_tax == r.income_tax.to_integral_value()
    cap = whole_dollars(whole_dollars(tax.social_security_benefits) * D("0.85"))
    assert r.taxable_social_security <= cap  # line 6b is rounded to whole dollars
