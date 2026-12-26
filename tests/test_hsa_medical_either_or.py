"""The HSA-while-working cap is measured against the one out-of-pocket figure the engine charges.

`run.py::_health_costs` charges the per-person entries when anyone in the plan has one, else
`spending.medical_annual`, never both. The validator used to add both, so the cap could exceed what
the engine charges. Synthetic households only.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from planner_engine.accounts import CashAccount, Hsa
from planner_engine.projection import (
    AccountPlan,
    ContributionPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import HealthPlan, PersonHealthCosts, PhaseHealthCosts
from planner_engine.rules import FilingStatus

D = Decimal
HOUSEHOLD = D(6000)


def _scenario(
    cap: Decimal,
    *working: tuple[str, Decimal | None],
    medical: Decimal = HOUSEHOLD,
    spouse: bool = True,
) -> Scenario:
    """One HSA with `cap`; `working` are (person, while-working out-of-pocket) entries."""
    hsa = AccountPlan(
        account=Hsa(id="hsa", owner="taxpayer", balance=D(20000)),
        asset_mix={"bonds": D(1)},
        contributions=ContributionPlan(hsa_medical_while_working=cap),
    )
    return Scenario(
        start_year=2026,
        end_year=2028,
        filing_status=FilingStatus.MFJ if spouse else FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1970, 6, 1), wages=D(90000)),
        spouse=PersonPlan(birth_date=date(1971, 6, 1), wages=D(30000)) if spouse else None,
        accounts=(hsa, AccountPlan(account=CashAccount(id="cash", balance=D(400000)))),
        spending=SpendingPlan(annual=D(50000), medical_annual=medical),
        health=HealthPlan(
            costs=tuple(
                PersonHealthCosts(
                    person=who,  # type: ignore[arg-type]
                    working=PhaseHealthCosts(out_of_pocket_annual=amount),
                )
                for who, amount in working
            )
        ),
    )


ENTRIES: tuple[tuple[str, Decimal | None], ...] = (("taxpayer", D(1500)), ("spouse", D(500)))


def test_household_mode_uses_the_household_figure() -> None:
    _scenario(D(6000))
    with pytest.raises(ValidationError, match="cannot exceed"):
        _scenario(D(6001))


def test_by_person_mode_uses_the_sum_of_working_entries() -> None:
    _scenario(D(2000), *ENTRIES, medical=D(0))
    with pytest.raises(ValidationError, match=r"expenses \(2000"):
        _scenario(D(2001), *ENTRIES, medical=D(0))


def test_both_present_the_household_figure_is_not_added_or_used() -> None:
    """Household 6,000 and entries 2,000: the engine charges 2,000, so the cap tops out there."""
    _scenario(D(2000), *ENTRIES)
    with pytest.raises(ValidationError, match=r"expenses \(2000"):
        _scenario(D(2001), *ENTRIES)
    # The old rule (6,000 + 2,000 = 8,000) would have let this through.
    with pytest.raises(ValidationError, match="cannot exceed"):
        _scenario(D(7000), *ENTRIES)


def test_a_blank_working_entry_does_not_switch_the_rule() -> None:
    _scenario(D(6000), ("taxpayer", None))


def test_a_single_filer_uses_only_their_own_entry() -> None:
    _scenario(D(1500), ("taxpayer", D(1500)), medical=D(0), spouse=False)
    with pytest.raises(ValidationError, match=r"expenses \(1500"):
        _scenario(D(1501), ("taxpayer", D(1500)), medical=D(0), spouse=False)


def test_health_costs_for_a_person_not_in_the_household_are_rejected() -> None:
    """So the UI must drop a removed spouse's costs; it cannot keep them hidden."""
    with pytest.raises(ValidationError, match="who is not in the household"):
        _scenario(D(0), ("spouse", D(900)), spouse=False)
