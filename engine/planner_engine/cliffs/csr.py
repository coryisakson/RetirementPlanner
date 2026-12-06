"""ACA cost-sharing-reduction (CSR) silver tiers, as headroom to the next tier boundary.

CSR lowers out-of-pocket costs on a marketplace silver plan: the plan's actuarial value (AV) steps
down as household income rises (94% -> 87% -> 73% -> standard 70% with no CSR). It needs premium
tax credit eligibility and a silver purchase, and it is not reconciled at tax filing, so it is an
out-of-pocket effect, not a tax or subsidy-dollar one: it adds nothing to the cliff cost. The tier
bounds are rule data (`aca.cost_sharing_reduction_tiers`); the percentages of FPL use the same
poverty line as the premium tax credit. Out-of-pocket maxima are not modelled.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.cliffs.common import Headroom, headroom, poverty_line
from planner_engine.locations.models import FplArea
from planner_engine.rules.models import TaxRules
from planner_engine.tax.common import TraceEntry, show, whole_dollars


def _pct(fraction: Decimal) -> str:
    return f"{fraction * 100:.0f}"


def csr_patient_share(rules: TaxRules, magi: Decimal, poverty_line: Decimal) -> Decimal:
    """Share of medical cost the patient pays on a silver plan at this ACA MAGI: the tier whose
    bound is at or above it (inclusive, as `csr_headroom` reads the tiers), else the standard
    silver plan. First-order: derived from actuarial value, not from deductibles or claims."""
    leaf = rules.aca.cost_sharing_patient_share.value
    if leaf is None:
        raise ValueError("rules have no aca.cost_sharing_patient_share")
    income = whole_dollars(magi)
    for tier in sorted(leaf.tiers, key=lambda t: t.max_fpl_pct):
        if income <= whole_dollars(tier.max_fpl_pct * poverty_line):
            return tier.patient_share
    return leaf.standard


def csr_headroom(
    rules: TaxRules,
    magi: Decimal,
    household_size: int,
    fpl_area: FplArea,
    margin: Decimal,
) -> tuple[Headroom, TraceEntry]:
    """Room to the next CSR tier boundary at or above `magi`; past the last tier, `over_by`."""
    aca = rules.aca
    tiers = aca.cost_sharing_reduction_tiers.value
    if not tiers:
        raise ValueError("rules have no aca.cost_sharing_reduction_tiers")
    ordered = sorted(tiers, key=lambda t: t.max_fpl_pct)
    fpl = poverty_line(
        aca.poverty_guidelines_used,
        fpl_area,
        household_size,
        rules.tax_year,
        "aca.poverty_guidelines_used",
    )
    income = whole_dollars(magi)
    index = len(ordered) - 1  # past every tier: report against the last boundary
    for i, tier in enumerate(ordered):
        if income <= whole_dollars(tier.max_fpl_pct * fpl):
            index = i
            break
    bound = ordered[index]
    after = f"{_pct(ordered[index + 1].av_pct)}% AV" if index + 1 < len(ordered) else "none"
    label = f"ACA Silver: {_pct(bound.av_pct)}%→{after} at {_pct(bound.max_fpl_pct)}% FPL"
    room = headroom(
        "aca_silver", label, income, whole_dollars(bound.max_fpl_pct * fpl), margin, rules.tax_year
    )
    lines: dict[str, Decimal] = {"4_poverty_line": fpl, "magi": income}
    if room.threshold is not None:
        lines["threshold"] = room.threshold
    if room.headroom is not None:
        lines["headroom_aca_silver"] = room.headroom
    if room.over_by is not None:
        lines["over_by"] = room.over_by
    trace = TraceEntry(
        step="aca_silver",
        description="ACA cost-sharing reduction: next silver-tier boundary at or above the ACA "
        "MAGI, as a share of the same poverty line the premium tax credit uses "
        f"({aca.poverty_guidelines_used.guideline_year} guidelines). CSR needs PTC eligibility "
        "and a marketplace silver plan, is not reconciled at tax filing, and adds no dollar cost "
        "here. Below 100% FPL the room is still reported, as the ACA room is (the ACA status "
        "there is below_lower_limit); past the last tier the standard 70% AV silver applies",
        rules={
            "aca.cost_sharing_reduction_tiers": show([t.model_dump(mode="json") for t in ordered])
        },
        lines=lines,
    )
    return room, trace
