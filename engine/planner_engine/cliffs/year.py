"""All cliffs for one household-year, after the year's tax (CLAUDE.md order: tax -> cliffs).

Coverage for the year comes in per person: the months on an ACA marketplace plan (with the
benchmark premium), the months on Medicare. Medicaid is tested for everyone under 65 not on
Medicare, when the location is US-resident and its profile says whether the state covers the
adult group. A person who is Medicaid-eligible is left out of the ACA coverage family (26 CFR
1.36B-2(c)(2)). Cliff costs are the subsidy the ACA cliff takes away plus the IRMAA surcharges;
they are reported, not charged to the year's spending (the spending input is taken to include
health costs).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated

from pydantic import Field

from planner_engine.accounts.money import Cents
from planner_engine.cliffs.aca import AcaInput, AcaMember, AcaResult, Month, premium_tax_credit
from planner_engine.cliffs.common import Headroom, headroom
from planner_engine.cliffs.csr import csr_headroom
from planner_engine.cliffs.irmaa import (
    IrmaaInput,
    IrmaaPersonInput,
    IrmaaResult,
    MagiSource,
    irmaa_headroom,
    irmaa_surcharges,
)
from planner_engine.cliffs.magi import aca_magi, irmaa_magi, magi_inputs, medicaid_magi
from planner_engine.cliffs.medicaid import (
    MedicaidInput,
    MedicaidPerson,
    MedicaidResult,
    medicaid_eligibility,
)
from planner_engine.locations.models import LocationProfile
from planner_engine.rules.models import TaxRules
from planner_engine.tax.common import ZERO, Frozen, TraceEntry, whole_dollars
from planner_engine.tax.federal import TaxResult
from planner_engine.tax.inputs import TaxInput


class PersonHealthYear(Frozen):
    owner: str
    age: int  # age on the birthday in the year
    coverage: str  # label for the year table, e.g. "aca", "aca -> medicare", "employer"
    aca_months: tuple[Month, ...] = ()
    slcsp_annual: Cents = ZERO  # nominal, full-year benchmark premium for this person
    premium_annual: Cents | None = None
    medicare_months: Annotated[int, Field(ge=0, le=12)] = 0
    part_d: bool = True


class HealthYear(Frozen):
    household_size: Annotated[int, Field(ge=1)]
    location: LocationProfile | None = None  # None: US resident, 48 states, Medicaid unknown
    people: tuple[PersonHealthYear, ...]
    aca_subsidy_cliff: bool | None = None  # law scenario override
    # The strategy's own ACA MAGI cap (a share of the poverty line less a buffer), reported as
    # headroom next to the cliff lines when set.
    aca_target_fpl_pct: int | None = None
    aca_target_buffer: Cents = ZERO
    irmaa_lookback_year: int | None = None  # set when someone is on Medicare
    irmaa_lookback_magi: Decimal | None = None
    irmaa_magi_source: MagiSource = "missing"
    near_cliff_margin: Cents = ZERO


class CliffYear(Frozen):
    magi: dict[str, Decimal]  # by definition: aca, medicaid, irmaa
    coverage: dict[str, str]
    aca: AcaResult | None
    medicaid: MedicaidResult | None
    irmaa: IrmaaResult | None
    aca_credit: Decimal
    aca_cliff_loss: Decimal
    irmaa_surcharge: Decimal
    cliff_cost: Decimal  # aca_cliff_loss + irmaa_surcharge
    medicaid_eligible: tuple[str, ...]
    headroom: tuple[Headroom, ...]
    near: tuple[str, ...]  # labels of thresholds within the margin
    trace: list[TraceEntry]


def evaluate_cliffs(
    health: HealthYear,
    tax_input: TaxInput,
    tax: TaxResult,
    rules: TaxRules,
    *,
    irmaa_headroom_rules: TaxRules | None = None,
) -> CliffYear:
    """ACA credit and cliff loss, Medicaid status, IRMAA for the year, and the headroom of this
    year's MAGI to each next threshold. `irmaa_headroom_rules` is the rule set of the premium year
    this year's MAGI will set (two years on); without it no IRMAA headroom is reported."""
    year = rules.tax_year
    margin = health.near_cliff_margin
    m = magi_inputs(tax_input, tax)
    magis = {d.definition: d for d in (aca_magi(m), medicaid_magi(m), irmaa_magi(m))}
    loc = health.location
    us = loc is None or loc.us_resident
    area = loc.fpl_area if loc is not None else "contiguous_48_and_dc"
    trace: list[TraceEntry] = [d.trace for d in magis.values()]
    notes: list[str] = []

    medicaid: MedicaidResult | None = None
    candidates = [p for p in health.people if p.medicare_months < 12 and p.age < 65]
    if not us:
        notes.append("not US-resident this year: no ACA marketplace or Medicaid")
    elif candidates:
        flag = loc.medicaid_expansion.value if loc is not None else None
        if flag is None:
            notes.append(
                "Medicaid not evaluated: the location's expansion setting is unknown"
                if loc is not None
                else "Medicaid not evaluated: no location profile"
            )
        else:
            medicaid = medicaid_eligibility(
                MedicaidInput(
                    tax_year=year,
                    household_income=magis["medicaid"].amount,
                    household_size=health.household_size,
                    fpl_area=area,
                    expansion_state=flag,
                    people=tuple(
                        MedicaidPerson(owner=p.owner, age=p.age, on_medicare=p.medicare_months > 0)
                        for p in candidates
                    ),
                ),
                rules,
                margin,
            )
            trace.extend(medicaid.trace)
    on_medicaid = medicaid.eligible if medicaid is not None else ()

    aca: AcaResult | None = None
    csr_room: Headroom | None = None
    enrolled = [p for p in health.people if p.aca_months] if us else []
    members = [p for p in enrolled if p.owner not in on_medicaid]
    for p in enrolled:
        if p.owner in on_medicaid:
            notes.append(
                f"{p.owner} is Medicaid-eligible, so not in the ACA coverage family "
                "(26 CFR 1.36B-2(c)(2)): no premium tax credit for them"
            )
    if members:
        aca = premium_tax_credit(
            AcaInput(
                tax_year=year,
                household_income=magis["aca"].amount,
                household_size=health.household_size,
                filing_status=tax_input.filing_status,
                fpl_area=area,
                members=tuple(
                    AcaMember(
                        owner=p.owner,
                        months=p.aca_months,
                        slcsp_annual=p.slcsp_annual,
                        premium_annual=p.premium_annual,
                    )
                    for p in members
                ),
                subsidy_cliff=health.aca_subsidy_cliff,
            ),
            rules,
            margin,
        )
        trace.extend(aca.trace)
        csr_room, csr_trace = csr_headroom(
            rules, magis["aca"].amount, health.household_size, area, margin
        )
        trace.append(csr_trace)

    irmaa: IrmaaResult | None = None
    on_medicare = [p for p in health.people if p.medicare_months]
    if on_medicare:
        lookback_year = health.irmaa_lookback_year
        if lookback_year is None:
            raise ValueError(f"{year}: someone is on Medicare but no IRMAA lookback year is given")
        irmaa = irmaa_surcharges(
            IrmaaInput(
                premium_year=year,
                filing_status=tax_input.filing_status,
                mfs_lived_with_spouse=tax_input.mfs_lived_with_spouse,
                lookback_year=lookback_year,
                lookback_magi=health.irmaa_lookback_magi,
                magi_source=health.irmaa_magi_source,
                people=tuple(
                    IrmaaPersonInput(owner=p.owner, months=p.medicare_months, part_d=p.part_d)
                    for p in on_medicare
                ),
            ),
            rules,
        )
        trace.extend(irmaa.trace)

    rooms: list[Headroom] = []
    if aca is not None and aca.headroom is not None:
        rooms.append(aca.headroom)
    if aca is not None and health.aca_target_fpl_pct is not None:
        pct, buffer = health.aca_target_fpl_pct, health.aca_target_buffer
        rooms.append(
            headroom(
                "aca_target",
                f"ACA cap: {pct}% FPL" + (f" less ${buffer:,.0f} buffer" if buffer else ""),
                whole_dollars(magis["aca"].amount),
                max(whole_dollars(Decimal(pct) / 100 * aca.poverty_line) - buffer, ZERO),
                margin,
                year,
                target_fpl_pct=pct,
            )
        )
    if csr_room is not None:
        rooms.append(csr_room)
    if medicaid is not None and medicaid.headroom is not None:
        rooms.append(medicaid.headroom)
    if irmaa_headroom_rules is not None:
        rooms.append(
            irmaa_headroom(
                irmaa_headroom_rules,
                tax_input.filing_status,
                magis["irmaa"].amount,
                margin,
                mfs_lived_with_spouse=tax_input.mfs_lived_with_spouse,
            )
        )
    near = tuple(r.label for r in rooms if r.near)
    credit = aca.credit if aca is not None else ZERO
    loss = aca.cliff_loss if aca is not None else ZERO
    surcharge = irmaa.total_surcharge if irmaa is not None else ZERO
    trace.append(
        TraceEntry(
            step="cliffs",
            description="Income-cliff effect = ACA subsidy lost to the cliff + IRMAA surcharges "
            "(both already inside health care); "
            f"headroom = MAGI still allowed before the next threshold (near: within {margin})"
            + ("".join(f"; {n}" for n in notes)),
            lines={
                "aca_credit": credit,
                "aca_cliff_loss": loss,
                "irmaa_surcharge": surcharge,
                "cliff_cost": loss + surcharge,
                **{f"headroom_{r.cliff}": r.headroom for r in rooms if r.headroom is not None},
            },
        )
    )
    return CliffYear(
        magi={k: v.amount for k, v in magis.items()},
        coverage={p.owner: p.coverage for p in health.people},
        aca=aca,
        medicaid=medicaid,
        irmaa=irmaa,
        aca_credit=credit,
        aca_cliff_loss=loss,
        irmaa_surcharge=surcharge,
        cliff_cost=loss + surcharge,
        medicaid_eligible=tuple(on_medicaid),
        headroom=tuple(rooms),
        near=near,
        trace=trace,
    )
