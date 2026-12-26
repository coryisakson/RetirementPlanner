"""CSR cost-sharing factor on medical spend (`law.aca_cost_sharing`, opt-in).

In a year on a marketplace plan the patient pays `medical_annual` x the share of the tier the
year's ACA MAGI falls in, 1 - AV: <=150% FPL 6% (94% AV), <=200% 13% (87%), <=250% 27% (73%), above
30% (standard 70% silver). First-order approximation: real out-of-pocket depends on deductibles
and use.

Hand calculation (2026 rules, 2025 guidelines, household of 1: FPL $15,650; MAGI = wages, cash
earns 0%): 150% = 23,475; 200% = 31,300; 250% = 39,125. With medical_annual 10,000 (start-year
dollars, indexed: 2026 index 1):
  wages 34,430 (220% FPL) -> patient pays 27% = 2,700;  wages 39,125 -> 2,700;
  wages 39,126 -> 30% = 3,000;  wages 23,475 -> 6% = 600;  wages 31,300 -> 13% = 1,300.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import CashAccount
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import (
    CoveragePeriod,
    HealthPlan,
    LawScenario,
    ProjectionResult,
    YearRow,
)
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus, load_rules_file
from premium_off import premiums_excluded
from test_projection_properties import RULES

D = Decimal
ROOT = Path(__file__).resolve().parents[1]
ZERO_RETURNS = Assumptions(
    inflation=D("0.025"),
    returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)
ACA = HealthPlan(
    coverage=(
        CoveragePeriod(
            person="taxpayer", kind="aca", start_year=2026, end_year=2028, slcsp_annual=D(8000)
        ),
    )
)


def scenario(
    wages: int,
    *,
    flag: bool | None,
    health: HealthPlan = ACA,
    born: date = date(1976, 4, 2),
    years: int = 1,
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=born, wages=D(wages)),
        accounts=(AccountPlan(account=CashAccount(id="cash", balance=D(2_000_000))),),
        spending=SpendingPlan(annual=D(20_000), medical_annual=D(10_000)),
        assumptions=ZERO_RETURNS,
        health=health,
        law=LawScenario(aca_cost_sharing=flag),
    )


def run(wages: int, **kw: object) -> ProjectionResult:
    return project_fixed(scenario(wages, **kw), RULES)  # type: ignore[arg-type]


def medical_paid(row: YearRow) -> Decimal:
    return row.spending - D(20_000)


def test_flag_off_leaves_medical_spend_at_the_full_amount() -> None:
    for flag in (None, False):
        row = run(34_430, flag=flag).rows[0]
        assert row.spending == 30_000
        assert all(t.step != "csr_cost_sharing" for t in row.trace)
    assert run(34_430, flag=None).rows == run(34_430, flag=False).rows


def test_aca_year_at_220_percent_pays_27_percent() -> None:
    row = run(34_430, flag=True).rows[0]
    assert row.cliffs.magi["aca"] == 34_430
    assert medical_paid(row) == 2_700
    entry = next(t for t in row.trace if t.step == "csr_cost_sharing")
    assert entry.lines["patient_share"] == D("0.27")
    assert entry.lines["medical_full"] == 10_000


@pytest.mark.parametrize(
    ("wages", "paid"),
    [
        (23_475, 600),  # 150% FPL: 94% AV tier, boundary inclusive
        (23_476, 1_300),  # one dollar over: 87% AV
        (31_300, 1_300),  # 200%
        (31_301, 2_700),
        (39_125, 2_700),  # 250%: still the 73% AV tier
        (39_126, 3_000),  # one dollar over: standard silver, 70% AV
        (90_000, 3_000),  # over the 400% cliff: still on a standard silver plan
    ],
)
def test_tier_boundaries(wages: int, paid: int) -> None:
    assert medical_paid(run(wages, flag=True).rows[0]) == paid


def test_rules_carry_the_patient_shares_with_provenance() -> None:
    aca = load_rules_file(ROOT / "rules" / "2026.yaml").aca
    leaf = aca.cost_sharing_patient_share
    assert leaf.value is not None
    assert [t.patient_share for t in leaf.value.tiers] == [D("0.06"), D("0.13"), D("0.27")]
    assert leaf.value.standard == D("0.30")
    # Derived from the AV tiers the CSR headroom already uses, never a second opinion.
    tiers = aca.cost_sharing_reduction_tiers.value
    assert [t.max_fpl_pct for t in leaf.value.tiers] == [t.max_fpl_pct for t in tiers]
    assert [1 - t.av_pct for t in tiers] == [t.patient_share for t in leaf.value.tiers]
    assert leaf.source is not None and leaf.source.startswith("https://")
    assert leaf.verified is not None
    assert leaf.note is not None and "first-order approximation" in leaf.note.lower()


def test_years_without_an_aca_plan_are_unaffected() -> None:
    nothing = HealthPlan()  # no coverage entered: no marketplace plan
    assert run(34_430, flag=True, health=nothing).rows[0].spending == 30_000
    # Medicare years: born 1960, 66 in 2026, on Medicare all year.
    medicare = run(34_430, flag=True, health=nothing, born=date(1960, 3, 1)).rows[0]
    assert medicare.spending == 30_000
    employer = HealthPlan(
        coverage=(
            CoveragePeriod(person="taxpayer", kind="employer", start_year=2026, end_year=2026),
        )
    )
    assert run(34_430, flag=True, health=employer).rows[0].spending == 30_000


def test_lifetime_totals_reflect_the_reduced_out_of_pocket() -> None:
    off = run(34_430, flag=False, years=3)
    on = run(34_430, flag=True, years=3)
    saved = sum((a.spending - b.spending for a, b in zip(off.rows, on.rows, strict=True)), D(0))
    # 73% of the indexed 10,000 each year (index 1, 1.025, 1.025^2), to the cent.
    expected = sum(
        (D(10_000) * D("0.73") * (D("1.025") ** n) for n in range(3)),
        D(0),
    )
    assert abs(saved - expected) <= D("0.03")
    # While working the saving is spent as leftover, not invested: the balance does not move.
    leftover = sum(
        (b.leftover_spent - a.leftover_spent for a, b in zip(off.rows, on.rows, strict=True)), D(0)
    )
    # Schema 26 charges the net ACA premium (2,527 in 2026: 8,000 less the 5,473 credit), so the
    # full-cost run's wages no longer cover spending + tax + premium and it draws a little cash
    # (48 in 2026). The saving shows up as leftover less that draw. Without the premium charge
    # the old equality holds exactly.
    drawn = sum(
        (a.withdrawals_total - b.withdrawals_total for a, b in zip(off.rows, on.rows, strict=True)),
        D(0),
    )
    assert leftover + drawn == saved
    with premiums_excluded():
        old_off = run(34_430, flag=False, years=3)
        old_on = run(34_430, flag=True, years=3)
    old_leftover = sum(
        (
            b.leftover_spent - a.leftover_spent
            for a, b in zip(old_off.rows, old_on.rows, strict=True)
        ),
        D(0),
    )
    assert old_leftover == saved
