"""Collectibles gain (28% rate gain) and property-class gains in the federal tax (A2).

Rule (IRC 1(h)(1)(F), 1(h)(4)-(5); Schedule D instructions, 28% Rate Gain Worksheet): a long-term
gain on a collectible is taxed at the ordinary rates, but never above 28%. Collectibles are
metal (bullion, coins), art, antiques, stamps, wine, and shares of a metals grantor trust.
Crypto held directly is property: its long-term gain uses the 0/15/20% stack. NIIT (IRC 1411)
applies to both. 2026 rules (rules/2026.yaml), single filer, standard deduction $16,100,
ordinary brackets 10% to 12,400, 12% to 50,400, 22% to 105,700, 24% to 201,775, 32% to 256,225,
35% to 640,600. SYNTHETIC households.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.rules import RulesBlockedError, TaxRules, load_rules_file
from planner_engine.tax import TaxInput, TaxResult, compute_federal_tax
from planner_engine.tax.inputs import Person

D = Decimal
ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def _run(rules: TaxRules, **kw: object) -> TaxResult:
    inp = TaxInput.model_validate({"filing_status": "single", "taxpayer": Person(age=50), **kw})
    return compute_federal_tax(inp, rules)


def test_collectible_gain_in_the_12_percent_bracket_pays_the_ordinary_rate(rules: TaxRules) -> None:
    """Wages 30,000 + collectible gain 5,000: taxable income 35,000 - 16,100 = 18,900, so the gain
    sits at 13,900-18,900, inside the 12% bracket (12,400-50,400). 12% < 28%, so the cap does not
    apply and the tax is exactly what 5,000 of extra wages would cost."""
    got = _run(rules, wages=30000, collectible_gain=5000)
    ordinary = _run(rules, wages=35000)
    assert got.taxable_income == D(18900)
    assert got.income_tax == ordinary.income_tax
    assert got.collectibles is not None
    assert got.collectibles.tax == got.income_tax - _run(rules, wages=30000).income_tax
    assert got.collectibles.rate_applied <= D("0.12")
    assert got.collectibles.method == "ordinary"


def test_collectible_gain_in_the_35_percent_bracket_pays_28_percent(rules: TaxRules) -> None:
    """Wages 400,000 + collectible gain 50,000. Taxable income 433,900; without the gain
    383,900, which is in the 35% bracket (256,225-640,600). Ordinary tax on the gain would be
    50,000 x 35% = 17,500; the cap gives 50,000 x 28% = 14,000. Tax on 383,900 is 103,134 (the
    formula: 256,225 bracket start tax + 35% of the excess). Income tax 103,134 + 14,000 =
    117,134. NIIT: MAGI 450,000 - 200,000 = 250,000 > NII 50,000, so 3.8% x 50,000 = 1,900."""
    got = _run(rules, wages=400000, collectible_gain=50000)
    assert got.income_tax == D(117134)
    assert got.niit.tax == D(1900)
    assert got.total_tax == D(119034)
    assert got.collectibles is not None
    assert got.collectibles.tax == D(14000)
    assert got.collectibles.rate_applied == D("0.28")
    assert got.collectibles.method == "capped"
    uncapped = _run(rules, wages=450000)
    assert got.income_tax < uncapped.income_tax  # the cap saved 3,500


def test_gain_straddling_brackets_takes_the_lower_of_the_two_totals(rules: TaxRules) -> None:
    """Wages 200,000 + collectible 30,000: gain sits at 183,900-213,900. Ordinary: 17,875 in the
    24% bracket (to 201,775) = 4,290 plus 12,125 at 32% = 3,880, 8,170 in all; 28% of 30,000 is
    8,400. The ordinary stacking is lower, so that is the tax (never above the ordinary rate)."""
    got = _run(rules, wages=200000, collectible_gain=30000)
    assert got.collectibles is not None
    assert got.collectibles.tax == D(8170)
    assert got.income_tax == _run(rules, wages=230000).income_tax


def test_collectible_gain_never_pays_more_than_28_percent_or_the_ordinary_rate(
    rules: TaxRules,
) -> None:
    for wages in (0, 20000, 60000, 120000, 250000, 700000):
        for gain in (1000, 25000, 90000, 400000):
            got = _run(rules, wages=wages, collectible_gain=gain)
            ordinary = _run(rules, wages=wages + gain)
            assert got.income_tax <= ordinary.income_tax  # never above the ordinary rate
            base = _run(rules, wages=wages)
            taxed = min(gain, got.taxable_income)  # the part inside taxable income
            assert got.income_tax - base.income_tax <= D("0.28") * taxed + 1  # whole-dollar slack


def test_property_class_gain_uses_the_0_15_20_stack(rules: TaxRules) -> None:
    """Crypto (property): a long-term gain of 30,000 on wages 30,000 -> taxable income 43,900,
    below the 0% line (49,450 single), so the gain is untaxed; 20,000 more of gain puts
    63,900 - 49,450 = 14,450 at 15%."""
    low = _run(rules, wages=30000, long_term_capital_gain=30000)
    assert low.income_tax == _run(rules, wages=30000, long_term_capital_gain=0).income_tax
    high = _run(rules, wages=30000, long_term_capital_gain=50000)
    base = _run(rules, wages=30000).income_tax  # tax on the 13,900 of ordinary taxable income
    # 63,900 total: 35,550 of gain fills 13,900-49,450 at 0%, the other 14,450 x 15% = 2,167.50,
    # which the return rounds half up to 2,168.
    assert high.income_tax - base == D(2168)
    assert high.collectibles is None


def test_niit_applies_to_collectible_gain_above_the_threshold(rules: TaxRules) -> None:
    """Wages 150,000 + collectible 60,000: MAGI 210,000, 10,000 over the 200,000 threshold; NII
    is 60,000, the smaller is 10,000: 3.8% x 10,000 = 380."""
    got = _run(rules, wages=150000, collectible_gain=60000)
    assert got.niit.tax == D(380)
    assert got.niit.net_investment_income == D(60000)


def test_a_collectible_loss_nets_against_other_long_term_gain(rules: TaxRules) -> None:
    """Schedule D netting: a 10,000 collectible loss offsets 10,000 of ordinary long-term gain."""
    got = _run(rules, wages=100000, long_term_capital_gain=10000, collectible_gain=-10000)
    assert got.capital_gains.net == D(0)
    assert got.collectibles is None


def test_trace_names_the_class_and_the_rate(rules: TaxRules) -> None:
    got = _run(rules, wages=400000, collectible_gain=50000)
    entry = next(t for t in got.trace if t.step == "collectibles_gain")
    assert "28%" in entry.description
    assert entry.rules["federal.collectibles_max_rate"] == "0.28"
    assert entry.lines["collectible_gain_taxed"] == D(50000)


def test_collectible_gain_blocks_the_run_when_the_rate_is_null(rules: TaxRules) -> None:
    federal = rules.federal.model_copy(
        update={
            "collectibles_max_rate": rules.federal.collectibles_max_rate.model_copy(
                update={"value": None}
            )
        }
    )
    broken = rules.model_copy(update={"federal": federal})
    with pytest.raises(RulesBlockedError):
        _run(broken, wages=400000, collectible_gain=50000)
    _run(broken, wages=400000)  # plans without collectibles are unaffected
