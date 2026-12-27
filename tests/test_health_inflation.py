"""`assumptions.health_inflation`: a separate yearly rate for entered health costs. SYNTHETIC
households; every number is a hand calculation.

* Inflation 3.1%, health inflation 5%, start year 2026: year k (0, 1, 2) indexes entered health
  dollars by 1.05**k (1, 1.05, 1.1025) and spending by 1.031**k (1, 1.031, 1.062961).
* Premium 6,300 -> 6,300 / 6,615 / 6,945.75; out-of-pocket 1,000 -> 1,000 / 1,050 / 1,102.50;
  household medical 6,000 -> 6,000 / 6,300 / 6,615; HSA cap 2,000 -> 2,000 / 2,100 / 2,205.
* Unset: the same entries index with 1.031**k, as before the field existed.
"""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine import __version__
from planner_engine.accounts import Hsa, TraditionalIra
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import (
    CoveragePeriod,
    HealthPlan,
    PersonHealthCosts,
    PhaseHealthCosts,
    ProjectionResult,
)
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus, load_rules_file

D = Decimal
ROOT = Path(__file__).resolve().parents[1]
RULES = [load_rules_file(ROOT / "rules" / "2026.yaml")]
RETURNS = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
INFLATION, HEALTH = D("0.031"), D("0.05")


def cents(x: Decimal) -> Decimal:
    return x.quantize(D("0.01"))


def costs() -> HealthPlan:
    return HealthPlan(
        costs=(
            PersonHealthCosts(
                person="taxpayer",
                before_65=PhaseHealthCosts(premium_annual=D(6300), out_of_pocket_annual=D(1000)),
            ),
        )
    )


def scenario(
    health: HealthPlan,
    *,
    health_inflation: Decimal | None,
    indexed: bool = True,
    medical: int = 0,
    born: date = date(1976, 4, 2),
    extra: tuple[AccountPlan, ...] = (),
    person: PersonPlan | None = None,
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2028,
        filing_status=FilingStatus.SINGLE,
        taxpayer=person or PersonPlan(birth_date=born),
        accounts=(
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(1_000_000)), asset_mix={"cash": D(1)}
            ),
            *extra,
        ),
        spending=SpendingPlan(annual=D(20_000), indexed=indexed, medical_annual=D(medical)),
        assumptions=Assumptions(
            inflation=INFLATION, health_inflation=health_inflation, returns=RETURNS
        ),
        health=health,
    )


def run(s: Scenario) -> ProjectionResult:
    return project_fixed(s, RULES)


def test_unset_indexes_entered_costs_with_general_inflation() -> None:
    rows = run(scenario(costs(), health_inflation=None)).rows
    k = [D(1), D("1.031"), D("1.062961")]
    assert [r.health_premiums.extra for r in rows] == [cents(D(6300) * i) for i in k]
    assert [r.out_of_pocket for r in rows] == [cents(D(1000) * i) for i in k]
    assert rows[1].health_premiums.extra == D("6495.30")
    assert rows[2].out_of_pocket == D("1062.96")
    step = next(t for t in rows[1].trace if t.step == "health_costs_entered")
    assert step.lines["spending_index"] == D("1.031")
    assert "health_index" not in step.lines


def test_unset_is_identical_to_a_plan_saved_before_the_field() -> None:
    s = scenario(costs(), health_inflation=None)
    dumped = json.loads(s.model_dump_json())
    assert dumped["assumptions"]["health_inflation"] is None
    del dumped["assumptions"]["health_inflation"]  # an older saved plan
    assert run(Scenario.model_validate(dumped)).model_dump_json() == run(s).model_dump_json()


def test_set_indexes_premium_and_out_of_pocket_at_the_health_rate_only() -> None:
    rows = run(scenario(costs(), health_inflation=HEALTH)).rows
    assert [r.health_premiums.extra for r in rows] == [D(6300), D("6615.00"), D("6945.75")]
    assert [r.out_of_pocket for r in rows] == [D(1000), D("1050.00"), D("1102.50")]
    # general spending still grows at 3.1%: 20,000 x 1.031
    assert rows[1].budget is not None and rows[1].budget.living == D("20620.00")
    step = next(t for t in rows[1].trace if t.step == "health_costs_entered")
    assert step.lines["health_index"] == D("1.05")
    assert "spending_index" not in step.lines
    assert "health inflation" in step.description


def test_household_medical_annual_fallback_uses_the_health_rate() -> None:
    rows = run(scenario(HealthPlan(), health_inflation=HEALTH, medical=6000)).rows
    assert [r.out_of_pocket for r in rows] == [D(6000), D("6300.00"), D("6615.00")]
    unset = run(scenario(HealthPlan(), health_inflation=None, medical=6000)).rows
    assert unset[1].out_of_pocket == D("6186.00")


def test_not_indexed_keeps_health_costs_flat() -> None:
    rows = run(scenario(costs(), health_inflation=HEALTH, indexed=False)).rows
    assert [r.health_premiums.extra for r in rows] == [D(6300)] * 3
    assert [r.out_of_pocket for r in rows] == [D(1000)] * 3


def _drawn(res: ProjectionResult, i: int) -> Decimal:
    return sum(
        (
            w.amount
            for w in res.rows[i].withdrawals
            if w.account_id == "hsa" and w.purpose == "medical"
        ),
        D(0),
    )


def test_hsa_medical_cap_indexes_with_the_health_rate() -> None:
    hsa = AccountPlan(
        account=Hsa(id="hsa", owner="taxpayer", balance=D(20000)),
        asset_mix={"bonds": D(1)},
        contributions=ContributionPlan(
            amount=D(0), indexed=False, hsa_medical_while_working=D(2000)
        ),
    )
    worker = PersonPlan(
        birth_date=date(1976, 4, 2), wages=D(90000), retirement_date=date(2040, 1, 1)
    )

    def build(rate: Decimal | None) -> Scenario:
        return scenario(
            HealthPlan(), health_inflation=rate, medical=6000, extra=(hsa,), person=worker
        )

    res = run(build(HEALTH))
    assert [_drawn(res, i) for i in range(3)] == [D(2000), D("2100.00"), D("2205.00")]
    assert _drawn(run(build(None)), 1) == D("2062.00")  # 2,000 x 1.031


def test_computed_premiums_stay_on_general_inflation() -> None:
    aca = HealthPlan(
        coverage=(
            CoveragePeriod(
                person="taxpayer",
                kind="aca",
                start_year=2026,
                end_year=2040,
                slcsp_annual=D(8000),
            ),
        )
    )
    a = run(scenario(aca, health_inflation=None)).rows
    b = run(scenario(aca, health_inflation=HEALTH)).rows
    assert [r.health_premiums.aca_gross for r in a] == [r.health_premiums.aca_gross for r in b]
    medicare = date(1960, 3, 15)
    pa = run(scenario(HealthPlan(), health_inflation=None, born=medicare)).rows
    pb = run(scenario(HealthPlan(), health_inflation=HEALTH, born=medicare)).rows
    assert [r.health_premiums.medicare_part_b for r in pa] == [
        r.health_premiums.medicare_part_b for r in pb
    ]
    assert [r.health_premiums.irmaa for r in pa] == [r.health_premiums.irmaa for r in pb]


def test_rejects_out_of_range_rate() -> None:
    with pytest.raises(ValueError):
        Assumptions(health_inflation=D("0.6"))


def test_engine_version_bumped() -> None:
    assert __version__ == "0.0.5"
