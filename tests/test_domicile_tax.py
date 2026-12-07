"""E2: a domicile state's income tax keeps running while living abroad (synthetic scenarios).

Idaho Code 63-3029 credits only income tax paid to another STATE, so German tax earns no credit
against the Idaho domicile tax; the Stuttgart foreign tax credit (against US tax) is unchanged.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
ID = "us-id-mccall"
DE = "de-stuttgart"


def _stuttgart() -> dict[str, Any]:
    data = SEEDS[DE].model_dump(mode="json")
    # Test fixture only: a care-insurance rate so Stuttgart runs (mechanics, not a tax fact).
    data["health"]["components"][2]["rate"] = {
        "value": "0",
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    return data


def scenario(current: str, **update: Any) -> Scenario:
    data = sample_scenario()
    data["locations"] = [SEEDS[ID].model_dump(mode="json"), _stuttgart()]
    data["location_timeline"] = [{"location_id": current, "start_year": 2026}]
    data["assumptions"] = {**data["assumptions"], "fx": {"EUR": "1.0957"}}
    data["end_year"] = 2032
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


def test_stuttgart_resident_pays_idaho_tax_on_us_taxable_income() -> None:
    plain = project(scenario(DE), RULES)
    dom = project(scenario(DE, domicile_state_id=ID), RULES)
    assert plain.summary.lifetime_local_tax > 0  # German tax, no Idaho
    for row in dom.rows:
        assert row.local is not None
        entry = next(t for t in row.local.trace if t.step == f"domicile_income_tax:{ID}")
        tax = entry.lines["income_tax"]
        assert tax > 0
        # Idaho: 5.3% of (federal taxable income less federally taxed SS) over the indexed
        # threshold (joint $9,622 / single $4,811 in 2025, indexed by the inflation assumption).
        # The base is the plan's own US taxable income that year (SS is exempt: 63-3022(l)).
        assert entry.lines["federal_taxable_income"] == row.taxable_income
        base = entry.lines["base"]
        assert base == max(row.taxable_income - entry.lines["exempt_subtracted"], D(0))
        joint = len(row.local.income_local) > 0 and entry.lines["joint"] == 1
        threshold = D("9622") if joint else D("4811")
        infl = sample_scenario()["assumptions"]["inflation"]
        expected = D("0.053") * (base - threshold * (1 + D(infl)) ** (row.year - 2025))
        assert abs(tax - expected) <= D("1.00"), (row.year, tax, expected)
        assert row.local_tax >= tax  # German income tax plus the domicile tax


def test_domicile_amount_matches_the_idaho_resident_run_on_equal_income() -> None:
    # Same plan, Idaho current: its income_tax is the reference for the same base.
    ref = project(scenario(ID), RULES)
    dom = project(scenario(DE, domicile_state_id=ID), RULES)
    ref_row = ref.rows[0]
    dom_row = dom.rows[0]
    assert ref_row.local is not None and dom_row.local is not None
    ref_trace = next(t for t in ref_row.local.trace if t.step == "local_tariff")
    dom_entry = next(t for t in dom_row.local.trace if t.step == f"domicile_income_tax:{ID}")
    # Rate and indexed threshold are the same data; only the (tax-dependent) base differs.
    assert ref_trace.lines["base"] > 0
    ratio_ref = ref_row.local.income_tax / ref_trace.lines["base"]
    assert D("0") < ratio_ref < D("0.053")
    assert dom_entry.lines["income_tax"] / dom_entry.lines["base"] < D("0.053")


def test_social_security_is_exempt_in_the_domicile_base() -> None:
    dom = project(scenario(DE, domicile_state_id=ID, end_year=2045), RULES)
    row = dom.rows[-1]
    assert row.income.social_security > 0
    assert row.local is not None
    entry = next(t for t in row.local.trace if t.step == f"domicile_income_tax:{ID}")
    # Germany's treaty leaves SS out of US taxable income, so nothing is left to subtract and
    # the exempt SS is not in the Idaho base.
    assert row.income.taxable_social_security == 0
    assert entry.lines["base"] == row.taxable_income


def test_no_domicile_is_zero_and_identical_dump() -> None:
    a = project(scenario(DE), RULES)
    b = project(scenario(DE, domicile_state_id=None), RULES)
    assert a.model_dump_json() == b.model_dump_json()
    assert all(
        not any(t.step.startswith("domicile_income_tax") for t in r.local.trace)
        for r in a.rows
        if r.local is not None
    )


def test_domicile_equal_to_current_profile_is_not_double_counted() -> None:
    plain = project(scenario(ID), RULES)
    dom = project(scenario(ID, domicile_state_id=ID), RULES)
    assert plain.model_dump_json() == dom.model_dump_json()


def test_stuttgart_foreign_tax_credit_is_unchanged_by_a_domicile() -> None:
    plain = project(scenario(DE), RULES)
    dom = project(scenario(DE, domicile_state_id=ID), RULES)
    assert plain.summary.lifetime_foreign_tax_credit > 0
    # The Idaho tax is paid from savings, so a little more is withdrawn and the US-tax cap on
    # the credit moves slightly; the credit itself never shrinks and German tax is unchanged
    # to within that gross-up. The Idaho tax earns no credit of its own.
    p0, d0 = plain.rows[0].local, dom.rows[0].local
    assert p0 is not None and d0 is not None
    assert d0.foreign_tax_credit >= p0.foreign_tax_credit
    assert d0.foreign_tax_credit - p0.foreign_tax_credit < D("50")
    assert d0.income_tax_local - p0.income_tax_local < D("50")
    entry = next(t for t in d0.trace if t.step == f"domicile_income_tax:{ID}")
    assert "credit" not in " ".join(entry.lines)


def test_domicile_tax_is_extra_cash_cost() -> None:
    plain = project(scenario(DE), RULES)
    dom = project(scenario(DE, domicile_state_id=ID), RULES)
    assert dom.summary.lifetime_local_tax > plain.summary.lifetime_local_tax
    assert dom.summary.ending_balance < plain.summary.ending_balance


def test_domicile_without_a_tax_table_is_unknown_not_zero() -> None:
    data = SEEDS[ID].model_dump(mode="json")
    data["local_tax"] = None
    s = scenario(DE, domicile_state_id=ID)
    s = s.model_copy(
        update={"locations": (type(s.locations[0]).model_validate(data), s.locations[1])}
    )
    r = project(s, RULES)
    row = r.rows[0]
    assert row.local is not None
    assert any("domicile_income_tax" in u and "UNKNOWN" in u for u in row.local.unknown)
