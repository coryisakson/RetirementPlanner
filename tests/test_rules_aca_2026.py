"""Pins the post-expiration ACA law in rules/2026.yaml: the enhanced (2021-2025) premium tax
credit is gone, so the 400% FPL cliff is back, excess advance credit is repaid in full, and the
cost-sharing-reduction silver tiers stop at 250% FPL. A rules edit that brings ARP-era law back
must fail here, not pass silently."""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

from planner_engine.rules import TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]


def _rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def test_2026_aca_rules_have_no_enhanced_subsidy_bands() -> None:
    aca = _rules().aca
    bands = aca.applicable_percentage.value
    assert max(b.fpl_to for b in bands) == Decimal("4.00")
    assert bands[-1].to_inclusive is True
    assert aca.upper_limit_fpl.value == Decimal("4.00")
    assert aca.subsidy_cliff.value is True
    assert aca.excess_aptc_repayment_capped.value is False


def test_2026_csr_tiers_stop_at_250_percent() -> None:
    tiers = _rules().aca.cost_sharing_reduction_tiers.value
    assert [t.max_fpl_pct for t in tiers] == [Decimal("1.5"), Decimal("2.0"), Decimal("2.5")]
    assert [t.av_pct for t in tiers] == [Decimal("0.94"), Decimal("0.87"), Decimal("0.73")]
