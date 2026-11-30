"""Medicaid adult-group eligibility by FPL percentage (42 CFR 435.119, 435.603).

In a state that covers the adult group, a person aged 19 to 64 who is not entitled to or enrolled
in Medicare qualifies when MAGI-based household income, less 5 percentage points of FPL (the
435.603(d)(4) disregard), is at or below 133% of the poverty line for the household size: the
138% line. The poverty guidelines are the ones in force in the year (`poverty_guidelines`).

Not modelled: other eligibility groups (parents and caretakers, pregnancy, children, aged, blind
and disabled with their asset tests), immigration and residency rules, state work requirements
(Idaho reviews them from 2027 under P.L. 119-21, noted in the trace), and monthly income
fluctuations (the annual MAGI / 12 is taken as every month's income).
"""

from __future__ import annotations

from decimal import ROUND_FLOOR, Decimal
from typing import Annotated, Literal

from pydantic import Field

from planner_engine.cliffs.common import Headroom, headroom, poverty_line
from planner_engine.locations.models import FplArea
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import ZERO, Frozen, TraceEntry, show, whole_dollars

MedicaidStatus = Literal[
    "eligible", "over_income", "not_adult_age", "on_medicare", "no_adult_group"
]


class MedicaidPerson(Frozen):
    owner: str
    age: int  # age on the birthday in the year
    on_medicare: bool


class MedicaidInput(Frozen):
    tax_year: int
    household_income: Decimal  # Medicaid MAGI, annual
    household_size: Annotated[int, Field(ge=1)]
    fpl_area: FplArea = "contiguous_48_and_dc"
    expansion_state: bool
    people: tuple[MedicaidPerson, ...]


class MedicaidPersonResult(Frozen):
    owner: str
    status: MedicaidStatus


class MedicaidResult(Frozen):
    household_income: Decimal
    monthly_income: Decimal
    poverty_line: Decimal
    fpl_year: int
    fpl_percent: Decimal  # household income / poverty line x 100, 2 decimals
    income_limit: Decimal  # the 138% line in dollars: (133% + 5%) x poverty line
    income_eligible: bool
    expansion_state: bool
    people: tuple[MedicaidPersonResult, ...]
    headroom: Headroom | None  # to the income line, when someone is adult-group eligible
    trace: list[TraceEntry]

    @property
    def eligible(self) -> tuple[str, ...]:
        return tuple(p.owner for p in self.people if p.status == "eligible")


def medicaid_eligibility(
    inp: MedicaidInput, rules: TaxRules, margin: Decimal = ZERO
) -> MedicaidResult:
    """Adult-group status for each person in `inp.people`. Pure."""
    if rules.tax_year != inp.tax_year:
        raise ValueError(f"rules are for {rules.tax_year}, the Medicaid input for {inp.tax_year}")
    check_runnable(rules, [Feature.MEDICAID])
    m = rules.medicaid
    standard, disregard = m.adult_group_fpl.value, m.income_disregard_fpl.value
    min_age, age_under = m.adult_group_min_age.value, m.adult_group_age_under.value
    assert standard is not None and disregard is not None
    assert min_age is not None and age_under is not None
    fpl = poverty_line(
        rules.poverty_guidelines,
        inp.fpl_area,
        inp.household_size,
        rules.tax_year,
        "poverty_guidelines",
    )
    income = whole_dollars(inp.household_income)
    # 435.603(d)(4) subtracts the disregard from income; comparing income with the standard plus
    # the disregard is the same test and gives the line in dollars.
    limit = (standard + disregard) * fpl
    income_ok = income <= limit
    out: list[MedicaidPersonResult] = []
    for p in inp.people:
        status: MedicaidStatus
        if not inp.expansion_state:
            status = "no_adult_group"
        elif p.on_medicare:
            status = "on_medicare"
        elif not min_age <= p.age < age_under:
            status = "not_adult_age"
        else:
            status = "eligible" if income_ok else "over_income"
        out.append(MedicaidPersonResult(owner=p.owner, status=status))
    in_group = [r for r in out if r.status in ("eligible", "over_income")]
    room = None
    if in_group:
        # Whole dollars: the last whole-dollar MAGI at or below the line.
        last_ok = limit.to_integral_value(rounding=ROUND_FLOOR)
        room = headroom(
            "medicaid",
            f"Medicaid adult group {(standard + disregard) * 100:.0f}% FPL",
            income,
            last_ok,
            margin,
            inp.tax_year,
        )
    work_note = (
        "; state work requirements under P.L. 119-21 (from 2027) are not modelled"
        if inp.expansion_state and inp.tax_year >= 2027
        else ""
    )
    trace = [
        TraceEntry(
            step="medicaid",
            description="Medicaid adult group (42 CFR 435.119): age "
            f"{min_age}-{age_under - 1}, not on Medicare, MAGI - "
            f"{disregard * 100:.0f}% FPL disregard <= {standard * 100:.0f}% FPL "
            f"({rules.poverty_guidelines.guideline_year} guidelines, {inp.fpl_area}); "
            + ("expansion state" if inp.expansion_state else "state does not cover the group")
            + work_note,
            rules={
                "medicaid.adult_group_fpl": show(standard),
                "medicaid.income_disregard_fpl": show(disregard),
                "medicaid.adult_group_min_age": show(min_age),
                "medicaid.adult_group_age_under": show(age_under),
                "poverty_guidelines.guideline_year": str(rules.poverty_guidelines.guideline_year),
            },
            lines={
                "household_size": Decimal(inp.household_size),
                "medicaid_magi": income,
                "monthly_income": (income / 12).quantize(Decimal("0.01")),
                "poverty_line": fpl,
                "income_limit": limit,
                **(
                    {"headroom": room.headroom}
                    if room is not None and room.headroom is not None
                    else {}
                ),
                **{f"eligible_{r.owner}": Decimal(r.status == "eligible") for r in out},
            },
        )
    ]
    return MedicaidResult(
        household_income=income,
        monthly_income=(income / 12).quantize(Decimal("0.01")),
        poverty_line=fpl,
        fpl_year=rules.poverty_guidelines.guideline_year,
        fpl_percent=(income / fpl * 100).quantize(Decimal("0.01")),
        income_limit=limit,
        income_eligible=income_ok,
        expansion_state=inp.expansion_state,
        people=tuple(out),
        headroom=room,
        trace=trace,
    )
