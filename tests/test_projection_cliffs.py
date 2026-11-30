"""Cliffs inside the projection: IRMAA lookback mapping, prior-year MAGI, coverage by year,
ACA cliff and Medicaid in a year row, cliff costs in the summary.

Households hold only cash at a 0% return, so MAGI is exactly the wages (no interest or gains).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_api.sample import MCCALL_IDAHO, sample_scenario
from planner_engine.accounts import CashAccount
from planner_engine.cliffs import tier_for
from planner_engine.locations import LocationProfile
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    ProjectionResult,
    RuleBook,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.projection.models import CoveragePeriod, HealthPlan, LawScenario
from planner_engine.projection.run import medicare_start
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
ZERO_RETURNS = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _single(
    birth: date,
    end_year: int,
    *,
    wages: int = 0,
    retire: date | None = None,
    spending: int = 20000,
    health: HealthPlan | None = None,
    location: LocationProfile | None = None,
    law: LawScenario | None = None,
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=end_year,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=birth, wages=D(wages), retirement_date=retire),
        accounts=(
            AccountPlan(
                account=CashAccount(id="cash", owner="taxpayer", balance=D(2_000_000)),
            ),
        ),
        spending=SpendingPlan(annual=D(spending)),
        assumptions=Assumptions(returns=dict(ZERO_RETURNS)),
        health=health or HealthPlan(),
        location=location,
        law=law or LawScenario(),
    )


def _row(result: ProjectionResult, year: int) -> Any:
    return next(r for r in result.rows if r.year == year)


def test_medicare_start_month() -> None:
    assert medicare_start(date(1963, 6, 15)) == (2028, 6)
    assert medicare_start(date(1963, 6, 1)) == (2028, 5)  # born on the 1st: the month before
    assert medicare_start(date(1963, 1, 1)) == (2027, 12)


def test_irmaa_lookback_income_at_63_sets_premiums_at_65(rules: list[TaxRules]) -> None:
    # Born 1963-06-15: 63 in 2026, 65 in 2028 (Medicare from June 2028: 7 months).
    # 2026 wages $300,000 (MAGI 300,000); retired from 2027 (MAGI 0).
    s = _single(date(1963, 6, 15), 2029, wages=300000, retire=date(2027, 1, 1))
    res = project(s, rules)
    r26, r28, r29 = _row(res, 2026), _row(res, 2028), _row(res, 2029)
    assert r26.cliffs.magi["irmaa"] == 300000
    assert r26.cliffs.irmaa is None  # not on Medicare yet
    # 2026's MAGI is measured against the 2028 tiers (projected rules) for headroom ...
    irmaa_rooms = [h for h in r26.cliffs.headroom if h.cliff == "irmaa"]
    assert [h.applies_to_year for h in irmaa_rooms] == [2028]
    # ... and sets the 2028 premiums.
    assert r28.cliffs.coverage == {"taxpayer": "medicare"}
    ir = r28.cliffs.irmaa
    assert (ir.lookback_year, ir.magi_source, ir.lookback_magi) == (2026, "projection", 300000)
    book_2028 = RuleBook(rules, s.assumptions.inflation).for_year(2028)
    tiers = book_2028.irmaa.tiers.value.individual
    # 2028 tiers projected at 2.5% for 2 years: tier 4 starts above 205,000 x 1.050625 = 215,378;
    # the top tier at 500,000 x 1.050625 = 525,313. 300,000 is tier 4.
    assert tier_for(tiers, D(300000)) == 4 == ir.tier
    # Part B 446.30 x 1.050625 = 468.89, Part D 83.30 x 1.050625 = 87.52 -> 556.41 x 7 months.
    assert ir.people[0].months == 7
    assert ir.total_surcharge == D("556.41") * 7
    # 2029 premiums use 2027 MAGI (no income): no surcharge.
    assert (_row(res, 2029).cliffs.irmaa.lookback_year, r29.cliffs.irmaa.tier) == (2027, 0)
    assert res.summary.irmaa_years == (2028,)
    assert res.summary.lifetime_irmaa_surcharge == D("556.41") * 7
    assert res.summary.lifetime_cliff_costs == D("556.41") * 7


def test_prior_year_magi_input_and_missing_lookback(rules: list[TaxRules]) -> None:
    # Born 1960: on Medicare all of 2026. 2024 MAGI entered as $150,000 (> 137,000, <= 171,000):
    # tier 2, (202.90 + 37.50) x 12 = 2,884.80. 2025 MAGI not entered: 2027 is flagged.
    s = _single(date(1960, 5, 10), 2028, health=HealthPlan(prior_magi={2024: D(150000)}))
    res = project(s, rules)
    ir26 = _row(res, 2026).cliffs.irmaa
    assert (ir26.lookback_year, ir26.magi_source, ir26.tier) == (2024, "prior_input", 2)
    assert ir26.total_surcharge == D("2884.80")
    ir27 = _row(res, 2027).cliffs.irmaa
    assert (ir27.lookback_year, ir27.magi_source, ir27.tier) == (2025, "missing", 0)
    assert _row(res, 2028).cliffs.irmaa.magi_source == "projection"
    assert res.summary.irmaa_missing_lookback_years == (2027,)


def test_prior_magi_must_be_before_start() -> None:
    with pytest.raises(ValueError, match="before start_year"):
        _single(date(1960, 5, 10), 2027, health=HealthPlan(prior_magi={2026: D(1)}))


ACA_2026 = HealthPlan(
    coverage=(
        CoveragePeriod(
            person="taxpayer", kind="aca", start_year=2026, end_year=2026, slcsp_annual=D(8000)
        ),
    )
)


def test_aca_cliff_cost_in_projection(rules: list[TaxRules]) -> None:
    # Single, 50, wages $70,000 (MAGI 70,000 > 4 x 15,650 = 62,600): over the cliff.
    # Without the cliff: 70,000 / 15,650 = 447% -> 0.0996; 8a = 6,972; credit 8,000 - 6,972 =
    # 1,028, all of it lost.
    s = _single(date(1976, 4, 2), 2026, wages=70000, health=ACA_2026)
    res = project(s, rules)
    aca = _row(res, 2026).cliffs.aca
    assert (aca.status, aca.credit, aca.cliff_loss) == ("over_cliff", 0, 1028)
    assert res.summary.lifetime_aca_cliff_loss == 1028
    assert res.summary.lifetime_cliff_costs == 1028
    assert res.summary.over_aca_cliff_years == (2026,)
    aca_lines = [t for t in _row(res, 2026).thresholds if t.key == "aca"]
    assert [(t.basis, t.amount) for t in aca_lines] == [("magi", 62600)]
    # Law scenario: enhanced-credit style, no cliff -> the credit is paid, nothing lost.
    off = s.model_copy(update={"law": LawScenario(aca_subsidy_cliff=False)})
    aca = _row(project(off, rules), 2026).cliffs.aca
    assert (aca.status, aca.credit, aca.cliff_loss, aca.cliff_source) == (
        "credit",
        1028,
        0,
        "law_scenario",
    )


def test_medicaid_eligible_person_gets_no_premium_tax_credit(rules: list[TaxRules]) -> None:
    # Single, 50, in Idaho, wages $20,000 <= 1.38 x 15,960 = 22,024.80: Medicaid-eligible, so not
    # in the ACA coverage family. Outside Idaho (no location) Medicaid is not evaluated and the
    # 128% FPL household gets the credit: 0.0210 x 20,000 = 420; 8,000 - 420 = 7,580.
    idaho = LocationProfile.model_validate(MCCALL_IDAHO)
    s = _single(date(1976, 4, 2), 2026, wages=20000, health=ACA_2026, location=idaho)
    c = _row(project(s, rules), 2026).cliffs
    assert c.medicaid_eligible == ("taxpayer",)
    assert c.aca is None and c.aca_credit == 0
    assert "Medicaid-eligible" in c.trace[-1].description
    medicaid_room = next(h for h in c.headroom if h.cliff == "medicaid")
    assert medicaid_room.headroom == 22024 - 20000
    c = _row(project(s.model_copy(update={"location": None}), rules), 2026).cliffs
    assert c.medicaid is None and c.aca is not None and c.aca.credit == 7580
    # Not US-resident: no ACA or Medicaid at all.
    abroad = idaho.model_copy(update={"us_resident": False})
    c = _row(project(s.model_copy(update={"location": abroad}), rules), 2026).cliffs
    assert c.aca is None and c.medicaid is None


def test_coverage_defaults_and_aca_to_medicare(rules: list[TaxRules]) -> None:
    # Born 1961-09-20: 65 in September 2026. ACA period through 2027 switches to Medicare.
    health = HealthPlan(
        coverage=(
            CoveragePeriod(
                person="taxpayer", kind="aca", start_year=2026, end_year=2027, slcsp_annual=D(12000)
            ),
        )
    )
    s = _single(date(1961, 9, 20), 2027, health=health)
    res = project(s, rules)
    c26 = _row(res, 2026).cliffs
    assert c26.coverage == {"taxpayer": "aca -> medicare"}
    assert c26.aca is not None and c26.aca.method == "monthly"
    assert c26.aca.members == ("taxpayer",)
    assert c26.irmaa is not None and c26.irmaa.people[0].months == 4
    assert _row(res, 2027).cliffs.coverage == {"taxpayer": "medicare"}
    # Without periods: employer while working, "other" when not, Medicare from 65.
    s = _single(date(1970, 1, 10), 2026, wages=50000)
    assert _row(project(s, rules), 2026).cliffs.coverage == {"taxpayer": "employer"}
    s = _single(date(1970, 1, 10), 2026)
    assert _row(project(s, rules), 2026).cliffs.coverage == {"taxpayer": "other"}


def test_coverage_validation() -> None:
    with pytest.raises(ValueError, match="SLCSP"):
        CoveragePeriod(person="taxpayer", kind="aca", start_year=2026)
    with pytest.raises(ValueError, match="overlap"):
        HealthPlan(
            coverage=(
                CoveragePeriod(person="taxpayer", kind="employer", start_year=2026),
                CoveragePeriod(person="taxpayer", kind="other", start_year=2030, end_year=2031),
            )
        )
    with pytest.raises(ValueError, match="not in the household"):
        _single(
            date(1970, 1, 1),
            2026,
            health=HealthPlan(
                coverage=(CoveragePeriod(person="spouse", kind="employer", start_year=2026),)
            ),
        )


def test_near_cliff_years_use_the_margin(rules: list[TaxRules]) -> None:
    # MAGI 60,000 is 2,600 under the 62,600 cliff: near with a $5,000 margin, not with $2,000.
    health = ACA_2026.model_copy(update={"near_cliff_margin": D(5000)})
    s = _single(date(1976, 4, 2), 2026, wages=60000, health=health)
    res = project(s, rules)
    assert res.summary.near_cliff_years == (2026,)
    assert _row(res, 2026).cliffs.near == ("ACA 400% FPL subsidy cliff",)
    s = s.model_copy(update={"health": ACA_2026.model_copy(update={"near_cliff_margin": D(2000)})})
    assert project(s, rules).summary.near_cliff_years == ()


def test_sample_plan_cliffs(rules: list[TaxRules]) -> None:
    res = project(Scenario.model_validate(sample_scenario()), rules)
    s = res.summary
    by_year = {r.year: r for r in res.rows}
    assert by_year[2031].cliffs.coverage == {"taxpayer": "aca", "spouse": "aca"}
    assert by_year[2033].cliffs.coverage["taxpayer"] == "aca -> medicare"
    assert by_year[2036].cliffs.coverage == {"taxpayer": "medicare", "spouse": "medicare"}
    assert s.lifetime_cliff_costs == s.lifetime_aca_cliff_loss + s.lifetime_irmaa_surcharge
    assert all(r.cliffs.cliff_cost >= 0 for r in res.rows)
    assert all(h.headroom is None or h.headroom >= 0 for r in res.rows for h in r.cliffs.headroom)
    assert any(t.basis == "taxable_income" for t in by_year[2031].thresholds)
