"""Out-of-pocket medical has two ways in: one household amount, or amounts by person and phase.

The Health tab derives the mode from the saved data (any out-of-pocket entry means "by person"),
so opening a plan changes nothing and the engine's either/or rule is untouched. These tests pin the
projections the UI's actions rely on. Synthetic households only; returns are zero so every change
is a flow.

Hand calculation (2026, inflation 2.5%, spending index 1.00 in the start year):
  household mode      medical_annual 10,000                         -> charged 10,000
  by person           taxpayer 1,500 working + spouse 0 (blank)     -> charged 1,500, not 11,500
  both present        the household 10,000 is ignored in that year  -> charged 1,500
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

from planner_engine.accounts import CashAccount
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    ProjectionResult,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import HealthPlan, PersonHealthCosts, PhaseHealthCosts
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus, load_rules_file

D = Decimal
ROOT = Path(__file__).resolve().parents[1]
RULES = [load_rules_file(ROOT / "rules" / "2026.yaml")]
HOUSEHOLD = D(10000)
ZERO = D(0)


def _plan(medical: Decimal = ZERO, costs: tuple[PersonHealthCosts, ...] = ()) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2027,
        filing_status=FilingStatus.MFJ,
        taxpayer=PersonPlan(birth_date=date(1970, 6, 1), wages=D(80000)),
        spouse=PersonPlan(birth_date=date(1971, 6, 1), wages=D(40000)),
        accounts=(AccountPlan(account=CashAccount(id="cash", balance=D(500000))),),
        spending=SpendingPlan(annual=D(60000), medical_annual=medical),
        assumptions=Assumptions(
            inflation=D("0.025"),
            returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
        ),
        health=HealthPlan(costs=costs),
    )


def _oop(
    taxpayer: str | None, spouse: str | None = None, premium: str | None = None
) -> tuple[PersonHealthCosts, ...]:
    def phase(oop: str | None, prem: str | None = None) -> PhaseHealthCosts:
        return PhaseHealthCosts(
            out_of_pocket_annual=None if oop is None else D(oop),
            premium_annual=None if prem is None else D(prem),
        )

    return (
        PersonHealthCosts(person="taxpayer", working=phase(taxpayer, premium)),
        PersonHealthCosts(person="spouse", working=phase(spouse)),
    )


def _run(s: Scenario) -> ProjectionResult:
    return project_fixed(s, RULES)


def _charged(r: ProjectionResult) -> list[Decimal]:
    return [row.out_of_pocket for row in r.rows]


def _reopened(s: Scenario) -> Scenario:
    """What opening a saved plan does: validate its stored JSON, nothing else."""
    return Scenario.model_validate_json(s.model_dump_json())


def test_household_only_plan_charges_the_household_figure() -> None:
    s = _plan(medical=HOUSEHOLD)
    assert _charged(_run(s)) == [D("10000.00"), D("10250.00")]
    assert _run(_reopened(s)) == _run(s)


def test_by_person_only_plan_charges_the_entries_and_a_blank_is_zero() -> None:
    s = _plan(costs=_oop("1500"))
    assert _charged(_run(s)) == [D("1500.00"), D("1537.50")]
    assert _run(_reopened(s)) == _run(s)


def test_a_plan_with_both_opens_unchanged_and_charges_only_the_entries() -> None:
    s = _plan(medical=HOUSEHOLD, costs=_oop("1500"))
    before = _run(s)
    assert _charged(before) == [D("1500.00"), D("1537.50")]  # the 10,000 is ignored, not added
    assert _run(_reopened(s)) == before  # opening runs nothing and rewrites nothing


def test_removing_the_ignored_household_figure_changes_no_result() -> None:
    """The conflict notice's "Remove it": medical_annual -> 0 is invisible to the projection."""
    both = _plan(medical=HOUSEHOLD, costs=_oop("1500"))
    assert _run(
        both.model_copy(
            update={"spending": both.spending.model_copy(update={"medical_annual": D(0)})}
        )
    ) == _run(both)


def test_proposed_split_keeps_the_household_value_and_ignores_it() -> None:
    """Apply: 10,000 / 2 people = 5,000 each in every phase; medical_annual keeps 10,000."""
    split = tuple(
        PersonHealthCosts(
            person=who,  # type: ignore[arg-type]
            working=PhaseHealthCosts(out_of_pocket_annual=D(5000)),
            before_65=PhaseHealthCosts(out_of_pocket_annual=D(5000)),
            age_65_plus=PhaseHealthCosts(out_of_pocket_annual=D(5000)),
        )
        for who in ("taxpayer", "spouse")
    )
    applied = _plan(medical=HOUSEHOLD, costs=split)
    assert applied.spending.medical_annual == HOUSEHOLD
    # Both alive and working: 5,000 + 5,000 = the household 10,000, so these years do not change.
    assert _charged(_run(applied)) == _charged(_run(_plan(medical=HOUSEHOLD)))


def test_switching_back_to_household_clears_only_out_of_pocket_and_keeps_premiums() -> None:
    """Switch: out_of_pocket_annual -> None on every entry; the premium stays."""
    by_person = _plan(medical=D(0), costs=_oop("1500", "500", premium="2000"))
    cleared = tuple(
        c.model_copy(
            update={
                "working": c.working.model_copy(update={"out_of_pocket_annual": None}),
            }
        )
        for c in by_person.health.costs
    )
    switched = by_person.model_copy(
        update={
            "health": by_person.health.model_copy(update={"costs": cleared}),
            # The field takes the per-person sum when the household figure was 0: 1,500 + 500.
            "spending": by_person.spending.model_copy(update={"medical_annual": D(2000)}),
        }
    )
    assert switched.health.costs[0].working.premium_annual == D(2000)
    # Household 2,000 replaces 1,500 + 500 = 2,000: the same charge.
    assert _charged(_run(switched)) == _charged(_run(by_person))
