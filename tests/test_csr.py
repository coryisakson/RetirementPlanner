"""ACA cost-sharing-reduction (silver tier) headroom.

Boundaries are hand calculations from the 2025 HHS poverty guidelines the 2026 ACA year uses
(rules/2026.yaml `aca.poverty_guidelines_used`): household of 1 = $15,650, household of 2 = $21,150.
  HH1: 1.5 x 15,650 = 23,475; 2.0 x 15,650 = 31,300; 2.5 x 15,650 = 39,125.
  HH2: 1.5 x 21,150 = 31,725; 2.0 x 21,150 = 42,300; 2.5 x 21,150 = 52,875.
Tier percentages are from the rules (healthcare.gov CSR page; Urban Institute CSR FAQ, July 2026).
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.cliffs import (
    HealthYear,
    PersonHealthYear,
    csr_headroom,
    evaluate_cliffs,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.tax import Person, TaxInput, compute_federal_tax

ROOT = Path(__file__).resolve().parents[1]
D = Decimal

L94 = "ACA Silver: 94%→87% AV at 150% FPL"
L87 = "ACA Silver: 87%→73% AV at 200% FPL"
L73 = "ACA Silver: 73%→none at 250% FPL"


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


@pytest.mark.parametrize(
    ("size", "magi", "label", "threshold"),
    [
        (1, 0, L94, 23475),
        (1, 23475, L94, 23475),
        (1, 23476, L87, 31300),
        (1, 31300, L87, 31300),
        (1, 31301, L73, 39125),
        (1, 39125, L73, 39125),
        (2, 31725, L94, 31725),
        (2, 31726, L87, 42300),
        (2, 42300, L87, 42300),
        (2, 42301, L73, 52875),
        (2, 52875, L73, 52875),
    ],
)
def test_next_boundary(rules: TaxRules, size: int, magi: int, label: str, threshold: int) -> None:
    room, _ = csr_headroom(rules, D(magi), size, "contiguous_48_and_dc", D(0))
    assert room.cliff == "aca_silver"
    assert room.label == label
    assert room.threshold == threshold
    assert room.headroom == threshold - magi
    assert room.over_by is None
    assert room.applies_to_year == 2026


@pytest.mark.parametrize(("size", "limit"), [(1, 39125), (2, 52875)])
def test_past_250_percent_reports_over_by(rules: TaxRules, size: int, limit: int) -> None:
    room, _ = csr_headroom(rules, D(limit + 1), size, "contiguous_48_and_dc", D(1000))
    assert room.threshold == limit
    assert room.headroom is None and room.over_by == 1
    assert not room.near
    room, _ = csr_headroom(rules, D(limit + 10_000), size, "contiguous_48_and_dc", D(0))
    assert room.over_by == 10_000


def test_near_flag_within_margin(rules: TaxRules) -> None:
    # HH2 200% line = 42,300: 1,000 below is within a 1,000 margin, 1,001 below is not.
    near, _ = csr_headroom(rules, D(41300), 2, "contiguous_48_and_dc", D(1000))
    far, _ = csr_headroom(rules, D(41299), 2, "contiguous_48_and_dc", D(1000))
    assert near.near and not far.near


def test_trace_cites_rule_and_headroom(rules: TaxRules) -> None:
    room, trace = csr_headroom(rules, D(40000), 2, "contiguous_48_and_dc", D(0))
    assert "aca.cost_sharing_reduction_tiers" in trace.rules
    assert trace.lines["headroom_aca_silver"] == room.headroom == 2300


def _year(wages: int, aca_months: tuple[int, ...] | None) -> tuple[HealthYear, TaxInput, object]:
    ti = TaxInput(
        filing_status=FilingStatus.MFJ,
        taxpayer=Person(age=58),
        spouse=Person(age=58),
        wages=D(wages),
    )
    people = tuple(
        PersonHealthYear(
            owner=o,
            age=58,
            coverage="aca" if aca_months else "employer",
            aca_months=aca_months or (),
            slcsp_annual=D(9000) if aca_months else D(0),
        )
        for o in ("taxpayer", "spouse")
    )
    return HealthYear(household_size=2, people=people, near_cliff_margin=D(5000)), ti, None


def test_evaluate_cliffs_adds_silver_room_for_aca_household(rules: TaxRules) -> None:
    health, ti, _ = _year(40000, tuple(range(1, 13)))
    tax = compute_federal_tax(ti, rules)
    cy = evaluate_cliffs(health, ti, tax, rules)
    assert cy.aca is not None
    silver = [h for h in cy.headroom if h.cliff == "aca_silver"]
    assert len(silver) == 1
    assert silver[0].label == L87 and silver[0].threshold == 42300
    assert silver[0].headroom == 2300 and silver[0].near
    assert L87 in cy.near
    assert any("headroom_aca_silver" in t.lines for t in cy.trace if t.step == "cliffs")
    # CSR adds no dollar cost.
    assert cy.cliff_cost == cy.aca_cliff_loss + cy.irmaa_surcharge


def test_evaluate_cliffs_no_silver_room_without_aca(rules: TaxRules) -> None:
    health, ti, _ = _year(40000, None)
    tax = compute_federal_tax(ti, rules)
    cy = evaluate_cliffs(health, ti, tax, rules)
    assert cy.aca is None
    assert all(h.cliff != "aca_silver" for h in cy.headroom)
    assert not any(t.step == "aca_silver" for t in cy.trace)
