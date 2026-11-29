"""Federal tax unit and boundary tests: threshold - $1, threshold, threshold + $1.

Thresholds are read from rules/2026.yaml, so these tests follow the rule file; the expected
amounts are worked out in the comments.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
import yaml

from planner_engine.rules import FilingStatus, RulesBlockedError, TaxRules, load_rules_file
from planner_engine.rules.loader import _DecimalLoader, parse_rules
from planner_engine.rules.models import Bracket
from planner_engine.tax import (
    Person,
    TaxInput,
    bracket_rate,
    bracket_tax,
    compute_federal_tax,
    net_investment_income_tax,
    qdcg_worksheet,
    regular_tax,
    senior_deduction,
    tax_table_tax,
    taxable_social_security,
)

RULES_2026 = Path(__file__).resolve().parents[1] / "rules" / "2026.yaml"
D = Decimal
S = FilingStatus


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(RULES_2026)


@pytest.fixture
def raw() -> dict[str, Any]:
    data = yaml.load(RULES_2026.read_text(), Loader=_DecimalLoader)
    assert isinstance(data, dict)
    return copy.deepcopy(data)


def _brackets(rules: TaxRules, status: FilingStatus) -> list[Bracket]:
    table = rules.federal.ordinary_brackets.value
    assert table is not None
    return table.get(status)


def _edge(rules: TaxRules, status: FilingStatus, rate: str) -> Decimal:
    return next(b.over for b in _brackets(rules, status) if b.rate == D(rate))


# --- Tax Table reproduces the IRS's 2025 table ----------------------------------------------------

# 2025 brackets (Rev. Proc. 2024-40 sec. 3.01, https://www.irs.gov/pub/irs-drop/rp-24-40.pdf), used
# only to check the Tax Table method against rows printed in the 2025 Tax Table
# (Pub. 1040 (2025), https://www.irs.gov/pub/irs-pdf/i1040tt.pdf).
B2025 = {
    "single": [(0, "0.10"), (11925, "0.12"), (48475, "0.22"), (103350, "0.24")],
    "mfj": [(0, "0.10"), (23850, "0.12"), (96950, "0.22"), (206700, "0.24")],
    "hoh": [(0, "0.10"), (17000, "0.12"), (64850, "0.22"), (103350, "0.24")],
}


@pytest.mark.parametrize(
    ("status", "income", "irs_table_tax"),
    [
        ("single", 3, 0),  # row 0-5
        ("single", 10, 1),  # row 5-15
        ("single", 30, 4),  # row 25-50
        ("single", 990, 99),  # row 975-1,000
        ("single", 3020, 303),  # row 3,000-3,050
        ("single", 12010, 1205),  # row 12,000-12,050
        ("mfj", 12010, 1203),
        ("mfj", 25300, 2562),  # the instructions' own example: $25,300 MFJ -> $2,562
        ("single", 99999, 16909),  # row 99,950-100,000
        ("mfj", 99999, 11823),
        ("hoh", 99999, 15170),
    ],
)
def test_tax_table_matches_2025_irs_rows(
    rules: TaxRules, status: str, income: int, irs_table_tax: int
) -> None:
    brackets = [Bracket(over=D(o), rate=D(r)) for o, r in B2025[status]]
    table = rules.federal.tax_table.value
    assert table is not None
    assert tax_table_tax(D(income), brackets, table) == D(irs_table_tax)


def test_formula_matches_2025_tax_computation_worksheet() -> None:
    # 2025 TCW Section A: 22% row subtracts 5,086.00; 37% row subtracts 42,979.75.
    single = [Bracket(over=D(o), rate=D(r)) for o, r in B2025["single"]]
    assert bracket_tax(D(100000), single) == D(100000) * D("0.22") - D("5086.00")
    full = [*single, Bracket(over=D(197300), rate=D("0.32"))]
    full += [Bracket(over=D(250525), rate=D("0.35")), Bracket(over=D(626350), rate=D("0.37"))]
    assert bracket_tax(D(700000), full) == D(700000) * D("0.37") - D("42979.75")


# --- ordinary bracket edges -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "rate", "below", "next_rate"),
    [
        (S.SINGLE, "0.22", "0.12", "0.22"),
        (S.MFJ, "0.24", "0.22", "0.24"),
        (S.HOH, "0.32", "0.24", "0.32"),
        (S.MFS, "0.37", "0.35", "0.37"),
        (S.QSS, "0.35", "0.32", "0.35"),
    ],
)
def test_bracket_edge(
    rules: TaxRules, status: FilingStatus, rate: str, below: str, next_rate: str
) -> None:
    brackets = _brackets(rules, status)
    edge = _edge(rules, status, rate)
    at = bracket_tax(edge, brackets)
    assert bracket_tax(edge - 1, brackets) == at - D(below)
    assert bracket_tax(edge + 1, brackets) == at + D(next_rate)
    assert bracket_rate(edge - 1, brackets) == D(below)
    assert bracket_rate(edge, brackets) == D(below)  # rates apply to income *over* the edge
    assert bracket_rate(edge + 1, brackets) == D(next_rate)


def test_bracket_edge_through_compute(rules: TaxRules) -> None:
    # Single 24% bracket starts over 105,700: tax at the edge = 1,240 + 4,560 + 12,166 = 17,966.
    edge = _edge(rules, S.SINGLE, "0.24")
    std = D(16100)
    out = []
    for ti in (edge - 1, edge, edge + 1):
        r = compute_federal_tax(
            TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=40), wages=ti + std), rules
        )
        assert r.taxable_income == ti
        out.append((r.income_tax, r.marginal_ordinary_rate))
    # 17,965.78 -> 17,966; 17,966; 17,966.24 -> 17,966
    assert out == [(D(17966), D("0.22")), (D(17966), D("0.22")), (D(17966), D("0.24"))]


def test_tax_table_rows_at_first_bracket_edge(rules: TaxRules) -> None:
    # MFJ 12% starts over 24,800. Row 24,750-24,800: midpoint 24,775 -> 2,477.50 -> 2,478.
    # Row 24,800-24,850: midpoint 24,825 -> 2,480 + 3 = 2,483.
    edge = _edge(rules, S.MFJ, "0.12")
    assert [regular_tax(x, S.MFJ, rules) for x in (edge - 1, edge, edge + 1)] == [
        D(2478),
        D(2483),
        D(2483),
    ]


def test_tax_table_cut_off(rules: TaxRules) -> None:
    table = rules.federal.tax_table.value
    assert table is not None
    cut = table.use_below
    brackets = _brackets(rules, S.SINGLE)
    # Below the cut-off: Tax Table row 99,950-100,000 at midpoint 99,975.
    assert regular_tax(cut - 1, S.SINGLE, rules) == tax_table_tax(cut - 1, brackets, table)
    assert regular_tax(cut, S.SINGLE, rules) == bracket_tax(cut, brackets)
    assert regular_tax(cut + 1, S.SINGLE, rules) == bracket_tax(cut + 1, brackets)
    assert regular_tax(cut, S.SINGLE, rules) > regular_tax(cut - 1, S.SINGLE, rules)


# --- Social Security tiers ------------------------------------------------------------------------


TEN_THOUSAND = Decimal(10000)


def _ss(
    rules: TaxRules, status: FilingStatus, other: Decimal, benefits: Decimal = TEN_THOUSAND
) -> Any:
    return taxable_social_security(
        benefits=benefits,
        other_income=other,
        tax_exempt_interest=D(0),
        exclusions=D(0),
        adjustments=D(0),
        status=status,
        mfs_lived_with_spouse=False,
        rules=rules,
    )


@pytest.mark.parametrize(
    ("status", "base", "adjusted"),
    [(S.SINGLE, 25000, 34000), (S.MFJ, 32000, 44000), (S.HOH, 25000, 34000), (S.MFS, 25000, 34000)],
)
def test_ss_tier_edges(rules: TaxRules, status: FilingStatus, base: int, adjusted: int) -> None:
    benefits = D(20000)
    half = benefits / 2  # line 2; large enough that it never caps line 15 here
    # 50% tier: provisional income = base - 1, base, base + 1.
    lines = [_ss(rules, status, D(base) - half + d, benefits) for d in (-1, 0, 1)]
    assert [r.lines.get("19", D(0)) for r in lines] == [D(0), D(0), D("0.50")]
    assert [r.taxable for r in lines] == [D(0), D(0), D(1)]  # 0.50 rounds half up
    # 85% tier: provisional income = adjusted base - 1, adjusted base, adjusted base + 1.
    tier1 = D(adjusted - base) / 2  # all of the 50% tier
    lines = [_ss(rules, status, D(adjusted) - half + d, benefits) for d in (-1, 0, 1)]
    assert [r.lines["19"] for r in lines] == [tier1 - D("0.5"), tier1, tier1 + D("0.85")]


def test_ss_mfs_lived_with_spouse_has_no_base(rules: TaxRules) -> None:
    r = taxable_social_security(
        benefits=D(10000),
        other_income=D(1),
        tax_exempt_interest=D(0),
        exclusions=D(0),
        adjustments=D(0),
        status=S.MFS,
        mfs_lived_with_spouse=True,
        rules=rules,
    )
    assert r.lines["19"] == (D(5000) + 1) * D("0.85")
    assert r.taxable == D(4251)


def test_ss_capped_at_85_percent_of_benefits(rules: TaxRules) -> None:
    r = _ss(rules, S.SINGLE, D(1_000_000))
    assert r.taxable == D(8500)


def test_ss_adjustments_and_exclusions(rules: TaxRules) -> None:
    # The FEIE add-back (line 5) and tax-exempt interest (line 4) raise provisional income;
    # adjustments (line 7) lower it.
    r = taxable_social_security(
        benefits=D(10000),
        other_income=D(10000),
        tax_exempt_interest=D(4000),
        exclusions=D(8000),
        adjustments=D(2000),
        status=S.SINGLE,
        mfs_lived_with_spouse=False,
        rules=rules,
    )
    assert r.provisional_income == D(5000 + 10000 + 4000 + 8000 - 2000)


# --- LTCG / QD 0%, 15%, 20% -----------------------------------------------------------------------


def _ltcg_edge(rules: TaxRules, status: FilingStatus, rate: str) -> Decimal:
    table = rules.federal.ltcg_qd_brackets.value
    assert table is not None
    return next(b.over for b in table.get(status) if b.rate == D(rate))


@pytest.mark.parametrize("status", list(S))
def test_ltcg_zero_to_fifteen(rules: TaxRules, status: FilingStatus) -> None:
    edge = _ltcg_edge(rules, status, "0.15")
    taxes = [
        qdcg_worksheet(
            taxable_income=edge + d,
            qualified_dividends=D(0),
            net_capital_gain=edge + d,
            status=status,
            rules=rules,
        ).tax
        for d in (-1, 0, 1)
    ]
    assert taxes == [D(0), D(0), D("0.15")]


@pytest.mark.parametrize("status", list(S))
def test_ltcg_fifteen_to_twenty(rules: TaxRules, status: FilingStatus) -> None:
    zero_top = _ltcg_edge(rules, status, "0.15")
    edge = _ltcg_edge(rules, status, "0.20")
    at = (edge - zero_top) * D("0.15")
    results = [
        qdcg_worksheet(
            taxable_income=edge + d,
            qualified_dividends=edge + d,
            net_capital_gain=D(0),
            status=status,
            rules=rules,
        )
        for d in (-1, 0, 1)
    ]
    assert [r.tax for r in results] == [at - D("0.15"), at, at + D("0.20")]
    assert [r.lines["20"] for r in results] == [D(0), D(0), D(1)]


def test_ltcg_stacks_on_ordinary_income(rules: TaxRules) -> None:
    # Ordinary income fills the 0% band first: 40,000 ordinary + 20,000 gain, single.
    # 0% on 49,450 - 40,000 = 9,450; 15% on 10,550 = 1,582.50.
    r = qdcg_worksheet(
        taxable_income=D(60000),
        qualified_dividends=D(0),
        net_capital_gain=D(20000),
        status=S.SINGLE,
        rules=rules,
    )
    assert r.lines["9"] == D(9450)
    assert r.lines["18"] == D("1582.50")


# --- NIIT -----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "threshold"),
    [(S.SINGLE, 200000), (S.HOH, 200000), (S.MFJ, 250000), (S.QSS, 250000), (S.MFS, 125000)],
)
def test_niit_threshold(rules: TaxRules, status: FilingStatus, threshold: int) -> None:
    results = [
        net_investment_income_tax(
            net_investment_income=D(50000), magi=D(threshold + d), status=status, rules=rules
        )
        for d in (-1, 0, 1, 14)
    ]
    assert [r.excess_magi for r in results] == [D(0), D(0), D(1), D(14)]
    # 3.8% x 1 = 0.038 -> 0; 3.8% x 14 = 0.532 -> 1 (Form 8960 line 17, whole dollars)
    assert [r.tax for r in results] == [D(0), D(0), D(0), D(1)]


def test_niit_limited_to_nii(rules: TaxRules) -> None:
    r = net_investment_income_tax(
        net_investment_income=D(1000), magi=D(400000), status=S.SINGLE, rules=rules
    )
    assert r.tax == D(38)


# --- senior deduction -----------------------------------------------------------------------------


def _senior(rules: TaxRules, status: FilingStatus, magi: Decimal, *ages: int) -> Any:
    persons = tuple(Person(age=a) for a in ages)
    return senior_deduction(status=status, persons=persons, magi=magi, rules=rules)


@pytest.mark.parametrize(
    ("status", "threshold", "ages"),
    [(S.SINGLE, 75000, (66,)), (S.MFJ, 150000, (66, 70)), (S.HOH, 75000, (80,))],
)
def test_senior_phaseout_start(
    rules: TaxRules, status: FilingStatus, threshold: int, ages: tuple[int, ...]
) -> None:
    r = [_senior(rules, status, D(threshold + d), *ages) for d in (-1, 0, 1, 9)]
    assert [x.reduction for x in r] == [D(0), D(0), D("0.06"), D("0.54")]
    # Line 35 to whole dollars: 5,999.94 -> 6,000; 5,999.46 -> 5,999.
    assert [x.per_person for x in r] == [D(6000), D(6000), D(6000), D(5999)]
    assert r[-1].amount == D(5999) * len(ages)


@pytest.mark.parametrize(("status", "end"), [(S.SINGLE, 175000), (S.MFJ, 250000)])
def test_senior_phaseout_end(rules: TaxRules, status: FilingStatus, end: int) -> None:
    ages = (70,) if status is S.SINGLE else (70, 70)
    r = [_senior(rules, status, D(end + d), *ages) for d in (-9, -1, 0, 1)]
    assert r[0].full_phaseout_magi == D(end)
    # 6,000 - 6% x (end - 9 - threshold) = 0.54 -> 1; 0.06 -> 0; 0; 0
    assert [x.per_person for x in r] == [D(1), D(0), D(0), D(0)]


def test_senior_age_and_status_rules(rules: TaxRules) -> None:
    assert _senior(rules, S.SINGLE, D(0), 64).amount == 0
    assert _senior(rules, S.SINGLE, D(0), 65).amount == D(6000)
    assert _senior(rules, S.MFJ, D(0), 65, 64).amount == D(6000)
    assert _senior(rules, S.MFJ, D(0), 65, 65).amount == D(12000)
    assert _senior(rules, S.MFS, D(0), 70).amount == 0
    no_ssn = senior_deduction(
        status=S.SINGLE, persons=(Person(age=70, has_valid_ssn=False),), magi=D(0), rules=rules
    )
    assert no_ssn.amount == 0


def test_senior_deduction_ends_after_2028(rules: TaxRules) -> None:
    from planner_engine.rules import project_rules

    r2029 = project_rules(rules, 2029, D("0.02"))
    assert _senior(r2029, S.SINGLE, D(0), 70).amount == 0
    assert not _senior(r2029, S.SINGLE, D(0), 70).in_effect
    assert _senior(project_rules(rules, 2028, D("0.02")), S.SINGLE, D(0), 70).amount == D(6000)


# --- standard deduction ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "taxpayer", "spouse", "expected"),
    [
        (S.SINGLE, Person(age=65), None, 16100 + 2050),
        (S.SINGLE, Person(age=65, blind=True), None, 16100 + 2 * 2050),
        (S.HOH, Person(age=64), None, 24150),
        (S.MFJ, Person(age=65), Person(age=65, blind=True), 32200 + 3 * 1650),
        (S.MFS, Person(age=70), None, 16100 + 1650),
        (S.QSS, Person(age=66), None, 32200 + 1650),
    ],
)
def test_standard_deduction(
    rules: TaxRules,
    status: FilingStatus,
    taxpayer: Person,
    spouse: Person | None,
    expected: int,
) -> None:
    r = compute_federal_tax(
        TaxInput(filing_status=status, taxpayer=taxpayer, spouse=spouse, wages=D(500000)), rules
    )
    assert r.standard_deduction.amount == D(expected)
    assert r.deduction_kind == "standard"


def test_itemized_ties_go_to_standard(rules: TaxRules) -> None:
    r = compute_federal_tax(
        TaxInput(
            filing_status=S.SINGLE,
            taxpayer=Person(age=40),
            wages=D(80000),
            itemized_deductions=D(16100),
        ),
        rules,
    )
    assert r.deduction_kind == "standard"


# --- inputs, blocking, trace --------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad",
    [
        {"filing_status": "mfj", "taxpayer": {"age": 40}},
        {"filing_status": "single", "taxpayer": {"age": 40}, "spouse": {"age": 40}},
        {"filing_status": "single", "taxpayer": {"age": 40}, "mfs_lived_with_spouse": True},
        {"filing_status": "single", "taxpayer": {"age": 40}, "qualified_dividends": 1},
        {"filing_status": "single", "taxpayer": {"age": 40}, "foreign_earned_income_exclusion": 1},
        {"filing_status": "single", "taxpayer": {"age": 40}, "wages": -1},
    ],
)
def test_rejects_inconsistent_input(bad: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        TaxInput.model_validate(bad)


def _null(raw: dict[str, Any], *path: str) -> TaxRules:
    node = raw
    for key in path:
        node = node[key]
    node.clear()
    node.update({"value": None, "todo": "TODO(verify) test placeholder"})
    return parse_rules(raw)


def test_null_ss_rule_blocks_only_households_with_benefits(raw: dict[str, Any]) -> None:
    rules = _null(raw, "federal", "ss_taxability", "base_amount")
    plain = TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=40), wages=D(50000))
    compute_federal_tax(plain, rules)
    with pytest.raises(RulesBlockedError, match=r"federal\.ss_taxability\.base_amount"):
        compute_federal_tax(plain.model_copy(update={"social_security_benefits": D(1)}), rules)


def test_null_senior_rule_blocks_only_seniors(raw: dict[str, Any]) -> None:
    rules = _null(raw, "federal", "senior_deduction", "phaseout_rate")
    compute_federal_tax(TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=40)), rules)
    with pytest.raises(RulesBlockedError, match="phaseout_rate"):
        compute_federal_tax(TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=70)), rules)


def test_null_bracket_table_blocks(raw: dict[str, Any]) -> None:
    rules = _null(raw, "federal", "tax_table")
    with pytest.raises(RulesBlockedError, match=r"federal\.tax_table"):
        compute_federal_tax(TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=40)), rules)


def test_trace_lists_rules_and_near_thresholds(rules: TaxRules) -> None:
    r = compute_federal_tax(
        TaxInput(
            filing_status=S.MFJ,
            taxpayer=Person(age=45),
            spouse=Person(age=45),
            wages=D(249500),
            taxable_interest=D(1000),
        ),
        rules,
        near_margin=D(600),
    )
    steps = [t.step for t in r.trace]
    assert steps[:2] == ["capital_gains", "agi"]
    assert {"deduction", "income_tax", "niit"} <= set(steps)
    niit = next(t for t in r.trace if t.step == "niit")
    assert niit.rules["federal.niit.threshold"] == "250000"
    near = {n.label: n.distance for n in r.near_thresholds}
    assert near == {"NIIT threshold": D(500)}
    assert (
        compute_federal_tax(
            TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=40), wages=D(16100 + 50000)),
            rules,
            near_margin=D(500),
        )
        .near_thresholds[0]
        .label
        == "22% bracket starts"
    )


def test_projected_rules_are_flagged(rules: TaxRules) -> None:
    from planner_engine.rules import project_rules

    r = compute_federal_tax(
        TaxInput(filing_status=S.SINGLE, taxpayer=Person(age=40), wages=D(60000)),
        project_rules(rules, 2027, D("0.025")),
    )
    assert r.projected_rule and r.tax_year == 2027
