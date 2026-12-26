"""Health premiums the cliff module computes, as cash the year pays.

ACA: the premium of the plan bought (months enrolled) less the premium tax credit (Form 8962
line 24); a person who is Medicaid-eligible is left out of the coverage family and pays none.
Medicare: the standard Part B premium for each month on Part B (CMS), plus the IRMAA adjustment
(Part B, and Part D when enrolled) from the lookback year's MAGI. The Part D plan premium itself
is not a rule value: it is entered with the plan's extra premiums. Employer and other premiums are
user entries and are not computed here.

The ACA part moves with the year's MAGI (withdrawals change MAGI, MAGI changes the credit), so the
step charges it inside the same gross-up as the tax. IRMAA uses the lookback year, so it does not.
"""

from __future__ import annotations

from planner_engine.accounts.money import Cents
from planner_engine.cliffs.year import CliffYear
from planner_engine.tax.common import ZERO, Frozen, TraceEntry


class HealthCharge(Frozen):
    """The computed health premiums charged to the year's cash need."""

    aca_gross: Cents = ZERO  # premium of the plan(s) bought
    aca_credit: Cents = ZERO  # premium tax credit
    aca_net: Cents = ZERO  # what the household pays
    medicare_part_b: Cents = ZERO  # standard Part B premium, months on Part B
    irmaa: Cents = ZERO  # IRMAA adjustments (Part B, plus Part D when enrolled)
    total: Cents = ZERO


def health_charge(cliffs: CliffYear | None) -> tuple[HealthCharge, TraceEntry | None]:
    """The year's computed premiums from its cliff evaluation, with the trace entry (None when
    there is nothing to charge)."""
    if cliffs is None:
        return HealthCharge(), None
    aca = cliffs.aca
    gross = aca.premium if aca is not None else ZERO
    credit = aca.credit if aca is not None else ZERO
    net = gross - credit
    ir = cliffs.irmaa
    part_b = sum((p.part_b_standard_annual for p in ir.people), ZERO) if ir is not None else ZERO
    adjustment = ir.total_surcharge if ir is not None else ZERO
    total = net + part_b + adjustment
    charge = HealthCharge(
        aca_gross=gross,
        aca_credit=credit,
        aca_net=net,
        medicare_part_b=part_b,
        irmaa=adjustment,
        total=total,
    )
    if not total and not gross:
        return charge, None
    entry = TraceEntry(
        step="health_premiums",
        description="Health premiums charged to the year's cash need: ACA premium less the "
        "premium tax credit (it moves with the year's MAGI, so it is solved with the tax), "
        "Medicare Part B standard premium for the months on Part B, and the IRMAA adjustment "
        "(lookback-year MAGI). Employer and extra premiums you entered are in spending",
        lines={
            "aca_premium": gross,
            "aca_credit": credit,
            "aca_net": net,
            "medicare_part_b": part_b,
            "irmaa": adjustment,
            "total": total,
        },
    )
    return charge, entry
