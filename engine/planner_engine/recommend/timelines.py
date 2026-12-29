"""Compare location timelines for one plan (BRIEF 3.2c outputs).

Each candidate is the scenario with a different `location_timeline` (same profiles, accounts,
strategy and returns), run through `project`. A candidate that needs a null profile or rule value
is listed as blocked with the values to fill in, not dropped, so the comparison still shows the
others. Rows: lifetime US tax (after the foreign tax credit), local tax, credits, health abroad,
asset taxes, living-cost spending, ACA credit and IRMAA, ending balances.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from planner_engine.projection.models import BudgetYear, LocationSegment, Scenario
from planner_engine.projection.run import project
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import RulesBlockedError
from planner_engine.tax.common import ZERO, Frozen


class TimelineCandidate(Frozen):
    label: str
    timeline: tuple[LocationSegment, ...]


class TimelineRow(Frozen):
    label: str
    timeline: tuple[LocationSegment, ...]
    ran: bool
    blocked: str | None = None  # message naming the null values
    blocked_paths: tuple[str, ...] = ()
    lifetime_us_tax: Decimal | None = None
    lifetime_local_tax: Decimal | None = None
    lifetime_foreign_tax_credit: Decimal | None = None
    lifetime_us_and_local_tax: Decimal | None = None
    lifetime_local_health_cost: Decimal | None = None
    lifetime_asset_tax: Decimal | None = None
    lifetime_spending: Decimal | None = None
    lifetime_aca_credit: Decimal | None = None
    lifetime_irmaa_surcharge: Decimal | None = None
    ending_balance: Decimal | None = None
    ending_balance_real: Decimal | None = None
    after_tax_ending_balance: Decimal | None = None
    shortfall_years: int | None = None
    score: Decimal | None = None
    # Major-costs S9 (D3): lifetime budget lines (nominal); `cost_buckets` gives the buckets.
    lifetime_budget: BudgetYear | None = None


class TimelineComparison(Frozen):
    rows: tuple[TimelineRow, ...]
    best: str | None  # most after-tax ending balance among the runs without shortfall
    reason: str


def default_candidates(scenario: Scenario) -> list[TimelineCandidate]:
    """The plan's own timeline, then each of its profiles for the whole horizon."""
    out: list[TimelineCandidate] = []
    if scenario.location_timeline:
        out.append(
            TimelineCandidate(label="Your plan's moves", timeline=scenario.location_timeline)
        )
    for p in scenario.locations:
        seg = (LocationSegment(location_id=p.id, start_year=scenario.start_year),)
        if seg != scenario.location_timeline:
            out.append(TimelineCandidate(label=f"{p.name or p.id} throughout", timeline=seg))
    return out


def compare_timelines(
    scenario: Scenario,
    verified_rules: Sequence[TaxRules],
    candidates: Sequence[TimelineCandidate] | None = None,
) -> TimelineComparison:
    rows: list[TimelineRow] = []
    for c in candidates if candidates is not None else default_candidates(scenario):
        s = Scenario.model_validate(
            {**scenario.model_dump(), "location_timeline": [x.model_dump() for x in c.timeline]}
        )
        try:
            r = project(s, verified_rules)
        except RulesBlockedError as err:
            rows.append(
                TimelineRow(
                    label=c.label,
                    timeline=c.timeline,
                    ran=False,
                    blocked=str(err).splitlines()[0],
                    blocked_paths=tuple(f"{b.path} ({err.tax_year})" for b in err.blocked),
                )
            )
            continue
        except ValueError as err:
            rows.append(
                TimelineRow(label=c.label, timeline=c.timeline, ran=False, blocked=str(err))
            )
            continue
        m = r.summary
        rows.append(
            TimelineRow(
                label=c.label,
                timeline=c.timeline,
                ran=True,
                lifetime_us_tax=m.lifetime_us_tax,
                lifetime_local_tax=m.lifetime_local_tax,
                lifetime_foreign_tax_credit=m.lifetime_foreign_tax_credit,
                lifetime_us_and_local_tax=m.lifetime_us_and_local_tax,
                lifetime_local_health_cost=m.lifetime_local_health_cost,
                lifetime_asset_tax=m.lifetime_asset_tax,
                lifetime_spending=sum((x.spending for x in r.rows), ZERO),
                lifetime_aca_credit=m.lifetime_aca_credit,
                lifetime_irmaa_surcharge=m.lifetime_irmaa_surcharge,
                ending_balance=m.ending_balance,
                ending_balance_real=m.ending_balance_real,
                after_tax_ending_balance=m.after_tax_ending_balance,
                shortfall_years=len(m.shortfall_years),
                score=m.score,
                lifetime_budget=m.lifetime_budget,
            )
        )
    ran = [x for x in rows if x.ran]
    ok = sorted(
        (x for x in ran if not x.shortfall_years),
        key=lambda x: -(x.after_tax_ending_balance or ZERO),
    )
    if ok:
        best = ok[0]
        reason = (
            f"{best.label}: largest after-tax ending balance without shortfall "
            f"({best.after_tax_ending_balance:,.0f}); US + local tax "
            f"{best.lifetime_us_and_local_tax:,.0f}."
        )
        if len(ok) > 1:
            gap = (best.after_tax_ending_balance or ZERO) - (ok[1].after_tax_ending_balance or ZERO)
            reason += f" Runner-up {ok[1].label}, {gap:,.0f} behind."
    else:
        reason = "No timeline ran without shortfall (or every one is blocked)."
    blocked = len(rows) - len(ran)
    if blocked:
        reason += f" {blocked} timeline(s) blocked by unverified values: fill them in the profile."
    return TimelineComparison(rows=tuple(rows), best=ok[0].label if ok else None, reason=reason)


__all__ = [
    "TimelineCandidate",
    "TimelineComparison",
    "TimelineRow",
    "compare_timelines",
    "default_candidates",
]
