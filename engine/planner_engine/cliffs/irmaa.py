"""Medicare IRMAA: Part B and Part D income-related monthly adjustments, per person.

The premium year Y uses the IRMAA MAGI of tax year Y - `irmaa.magi_lookback_years` (2): income
at 63 sets the premiums at 65. The tier table follows the filing status (joint, individual, or
married filing separately and lived with the spouse); the tiers are the CMS amounts for the
premium year. A tier's lower bound is exclusive ("greater than") except where the rules mark it
`from_inclusive` (the top tiers, "greater than or equal to"). Each enrolled person pays the
adjustment for each month on Part B (and Part D, if enrolled), whatever the other spouse's status.

Not modelled: the "life-changing event" appeal (SSA-44) that can substitute a more recent year's
MAGI after retirement, marriage, divorce or death (noted in the trace); using a two-years-ago
return that was not filed (SSA then uses three years ago); Part D premiums themselves and Part B
late-enrolment penalties.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from planner_engine.cliffs.common import Headroom, headroom
from planner_engine.rules.models import FilingStatus, IrmaaTier, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import ZERO, Frozen, TraceEntry, show, whole_dollars

TierTable = Literal["individual", "joint", "mfs_lived_with_spouse"]
MagiSource = Literal["projection", "prior_input", "missing"]


def tier_table(filing_status: FilingStatus, mfs_lived_with_spouse: bool = False) -> TierTable:
    if filing_status is FilingStatus.MFJ:
        return "joint"
    if filing_status is FilingStatus.MFS and mfs_lived_with_spouse:
        return "mfs_lived_with_spouse"
    return "individual"


def _in_tier(tier: IrmaaTier, magi: Decimal) -> bool:
    if tier.magi_from is None:
        return True
    return magi >= tier.magi_from if tier.from_inclusive else magi > tier.magi_from


def tier_for(tiers: list[IrmaaTier], magi: Decimal) -> int:
    """Index of the tier `magi` falls in (0 = no adjustment)."""
    return max(i for i, t in enumerate(tiers) if _in_tier(t, magi))


def last_magi_in_tier(tiers: list[IrmaaTier], index: int) -> Decimal | None:
    """Highest whole-dollar MAGI still in tier `index` (None for the top tier)."""
    if index + 1 >= len(tiers):
        return None
    nxt = tiers[index + 1]
    assert nxt.magi_from is not None
    return nxt.magi_from - 1 if nxt.from_inclusive else nxt.magi_from


def irmaa_headroom(
    rules: TaxRules,
    filing_status: FilingStatus,
    magi: Decimal,
    margin: Decimal,
    *,
    mfs_lived_with_spouse: bool = False,
) -> Headroom:
    """Headroom of tax-year MAGI against the tiers of premium year `rules.tax_year`."""
    check_runnable(rules, [Feature.IRMAA])
    table = tier_table(filing_status, mfs_lived_with_spouse)
    assert rules.irmaa.tiers.value is not None
    tiers: list[IrmaaTier] = getattr(rules.irmaa.tiers.value, table)
    magi = whole_dollars(magi)
    i = tier_for(tiers, magi)
    return headroom(
        "irmaa",
        f"IRMAA tier {i} -> {i + 1} ({table}, premiums {rules.tax_year})"
        if i + 1 < len(tiers)
        else f"IRMAA top tier ({table}, premiums {rules.tax_year})",
        magi,
        last_magi_in_tier(tiers, i),
        margin,
        rules.tax_year,
    )


class IrmaaPersonInput(Frozen):
    owner: str
    months: Annotated[int, Field(ge=0, le=12)]  # months on Part B in the premium year
    part_d: bool = True  # enrolled in Part D (pays the Part D adjustment too)


class IrmaaInput(Frozen):
    premium_year: int
    filing_status: FilingStatus
    mfs_lived_with_spouse: bool = False
    lookback_year: int
    lookback_magi: Decimal | None  # None: not known (assumed below the first tier)
    magi_source: MagiSource
    people: tuple[IrmaaPersonInput, ...]


class IrmaaPersonResult(Frozen):
    owner: str
    months: int
    tier: int
    part_b_monthly_adjustment: Decimal
    part_d_monthly_adjustment: Decimal
    monthly_surcharge: Decimal
    annual_surcharge: Decimal
    part_b_standard_annual: Decimal  # the standard Part B premium for the months (not a cliff cost)


class IrmaaResult(Frozen):
    premium_year: int
    lookback_year: int
    lookback_magi: Decimal | None
    magi_source: MagiSource
    table: TierTable
    tier: int
    people: tuple[IrmaaPersonResult, ...]
    total_surcharge: Decimal
    trace: list[TraceEntry]


def irmaa_surcharges(inp: IrmaaInput, rules: TaxRules) -> IrmaaResult:
    """IRMAA for each enrolled person in premium year `inp.premium_year`. Pure."""
    if rules.tax_year != inp.premium_year:
        raise ValueError(f"rules are for {rules.tax_year}, the premium year is {inp.premium_year}")
    check_runnable(rules, [Feature.IRMAA])
    ir = rules.irmaa
    lookback, standard = ir.magi_lookback_years.value, ir.part_b_standard_premium_monthly.value
    assert lookback is not None and standard is not None and ir.tiers.value is not None
    if inp.lookback_year != inp.premium_year - lookback:
        raise ValueError(
            f"premium year {inp.premium_year} uses the MAGI of {inp.premium_year - lookback}, "
            f"not {inp.lookback_year}"
        )
    table = tier_table(inp.filing_status, inp.mfs_lived_with_spouse)
    tiers: list[IrmaaTier] = getattr(ir.tiers.value, table)
    magi = whole_dollars(inp.lookback_magi) if inp.lookback_magi is not None else ZERO
    i = tier_for(tiers, magi)
    tier = tiers[i]
    people: list[IrmaaPersonResult] = []
    for p in inp.people:
        part_d = tier.part_d_monthly_adjustment if p.part_d else ZERO
        monthly = tier.part_b_monthly_adjustment + part_d
        people.append(
            IrmaaPersonResult(
                owner=p.owner,
                months=p.months,
                tier=i,
                part_b_monthly_adjustment=tier.part_b_monthly_adjustment,
                part_d_monthly_adjustment=part_d,
                monthly_surcharge=monthly,
                annual_surcharge=monthly * p.months,
                part_b_standard_annual=standard * p.months,
            )
        )
    total = sum((p.annual_surcharge for p in people), ZERO)
    source_text = {
        "projection": "from the projection",
        "prior_input": "entered as prior-year MAGI",
        "missing": "NOT ENTERED: assumed below the first tier",
    }[inp.magi_source]
    bound = (
        "no lower bound"
        if tier.magi_from is None
        else f"MAGI {'>=' if tier.from_inclusive else '>'} {tier.magi_from}"
    )
    trace = [
        TraceEntry(
            step="irmaa",
            description=f"IRMAA {inp.premium_year}: {inp.lookback_year} MAGI ({source_text}) "
            f"on the {table} table -> tier {i} ({bound}); per person, Part B adjustment + Part D "
            "adjustment if enrolled, x months on Part B. A life-changing-event appeal (SSA-44) "
            "is not modelled",
            rules={
                "irmaa.magi_lookback_years": show(lookback),
                "irmaa.part_b_standard_premium_monthly": show(standard),
                f"irmaa.tiers.{table}[{i}]": show(tier),
            },
            lines={
                "lookback_magi": magi,
                "tier": Decimal(i),
                **{f"months_{p.owner}": Decimal(p.months) for p in people},
                **{f"surcharge_{p.owner}": p.annual_surcharge for p in people},
                "total_surcharge": total,
            },
        )
    ]
    return IrmaaResult(
        premium_year=inp.premium_year,
        lookback_year=inp.lookback_year,
        lookback_magi=inp.lookback_magi,
        magi_source=inp.magi_source,
        table=table,
        tier=i,
        people=tuple(people),
        total_surcharge=total,
        trace=trace,
    )
