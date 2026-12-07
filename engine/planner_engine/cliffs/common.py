"""Shared cliff pieces: the poverty line for a household and the distance-to-threshold record."""

from __future__ import annotations

from decimal import Decimal
from typing import Literal

from planner_engine.locations.models import FplArea
from planner_engine.rules.models import Leaf, PovertyGuidelines, PovertyTable
from planner_engine.tax.common import Frozen, need

CliffKind = Literal["aca", "aca_silver", "aca_target", "medicaid", "irmaa"]


def poverty_line(
    guidelines: PovertyGuidelines, area: FplArea, household_size: int, tax_year: int, path: str
) -> Decimal:
    """HHS poverty guideline for `household_size` people (sizes over 8 add `each_additional`)."""
    if household_size < 1:
        raise ValueError("household size must be at least 1")
    leaf: Leaf[PovertyTable] = getattr(guidelines, area)
    table = need(leaf, f"{path}.{area}", tax_year, "poverty line")
    if household_size <= 8:
        return table.sizes_1_to_8[household_size - 1]
    return table.sizes_1_to_8[7] + table.each_additional * (household_size - 8)


class Headroom(Frozen):
    """How far this year's MAGI is from the next threshold where the cliff gets worse.

    `threshold` is the last MAGI that keeps the current result (inclusive): one more dollar
    crosses. `headroom` = threshold - MAGI, never negative; `over_by` is set instead when MAGI is
    already past a threshold the household was trying to stay under (e.g. the ACA cliff).
    `near` uses the scenario's margin. Whole dollars.
    """

    cliff: CliffKind
    label: str
    magi: Decimal
    threshold: Decimal | None  # None: no worsening threshold above (top IRMAA tier, no cliff)
    headroom: Decimal | None
    over_by: Decimal | None = None
    near: bool = False
    applies_to_year: int  # the year whose costs it affects (IRMAA: two years later)
    target_fpl_pct: int | None = None  # aca_target only: the cap as a percent of FPL


def headroom(
    cliff: CliffKind,
    label: str,
    magi: Decimal,
    last_ok: Decimal | None,
    margin: Decimal,
    applies_to_year: int,
    target_fpl_pct: int | None = None,
) -> Headroom:
    """Distance from `magi` up to `last_ok`, the highest MAGI that keeps the current result."""
    if last_ok is None:
        return Headroom(
            cliff=cliff,
            label=label,
            magi=magi,
            threshold=None,
            headroom=None,
            applies_to_year=applies_to_year,
            target_fpl_pct=target_fpl_pct,
        )
    room = last_ok - magi
    if room < 0:
        return Headroom(
            cliff=cliff,
            label=label,
            magi=magi,
            threshold=last_ok,
            headroom=None,
            over_by=-room,
            applies_to_year=applies_to_year,
            target_fpl_pct=target_fpl_pct,
        )
    return Headroom(
        cliff=cliff,
        label=label,
        magi=magi,
        threshold=last_ok,
        headroom=room,
        near=room <= margin,
        applies_to_year=applies_to_year,
        target_fpl_pct=target_fpl_pct,
    )
