"""Turns a scenario's `StrategyPlan` into the one-year step's inputs for each year.

- Withdrawal policy: baseline (step default), proportional, pre-tax first, or bracket fill with
  the year's dollar ceiling from the rules. "tax_minimizing" is resolved before the projection
  runs (`planner_engine.recommend.search`), so it never reaches a year.
- Roth conversions: sources are each owner's traditional IRAs, then the pre-tax part of plans of
  an employer the owner has left (a direct rollover to the Roth IRA), only in the owner's years
  of the conversion range. A Roth IRA is added for an owner who has none.
- QCDs: the giving in the spending plan, split taxpayer first (up to the annual limit), then the
  spouse.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Literal

from planner_engine.accounts.ages import year_reaching
from planner_engine.accounts.models import Account, EmployerPlan, RothIra, TraditionalIra
from planner_engine.accounts.money import ZERO, cents
from planner_engine.markets.returns import AssetClass
from planner_engine.projection.models import Scenario
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.requirements import rmd_applicable_age
from planner_engine.step import ConversionSpec
from planner_engine.strategies.ceilings import Ceiling, bracket_ceiling, irmaa_ceiling
from planner_engine.strategies.models import (
    CEILING_LABELS,
    THRESHOLD_LABELS,
    WITHDRAWAL_LABELS,
    ConversionLimits,
    StrategyPlan,
)
from planner_engine.strategies.withdrawal_order import (
    BracketFill,
    MagiCapFill,
    PreTaxFirst,
    Proportional,
    WithdrawalPolicy,
)


def describe(strategy: StrategyPlan) -> str:
    w = strategy.withdrawal
    out = WITHDRAWAL_LABELS[w.kind]
    if w.kind == "bracket_fill":
        out += f" ({CEILING_LABELS[w.ceiling]}" + (", past the need" if w.fill_beyond_need else "")
        out += ")"
    if w.kind == "cap_fill" and w.magi_cap_fpl_pct is not None:
        out += f" ({w.magi_cap_fpl_pct}% of the poverty line" + (
            f", ${w.magi_buffer_usd:,} buffer" if w.magi_buffer_usd else ""
        )
        out += ")"
    c = strategy.roth_conversion
    if c.kind == "fixed":
        out += f"; Roth conversions {c.amount}/yr"
    elif c.kind == "fill_to_bracket":
        out += f"; Roth conversions to {CEILING_LABELS[c.ceiling]}"
    elif c.kind == "fill_to_threshold":
        out += f"; Roth conversions to {THRESHOLD_LABELS[c.threshold]}"
        if c.threshold == "aca_target":
            out += f" ({c.aca_target_fpl_pct}%)"
    elif c.kind == "schedule":
        years = sorted({*c.schedule, *c.fill})
        span = f"{years[0]}-{years[-1]}" if years else "no years"
        out += f"; Roth conversion schedule ({len(years)} years, {span})"
    if c.kind != "none" and c.limits.active:
        out += f"; limits: {describe_limits(c.limits)}"
    for loc, lw in sorted(strategy.withdrawal_by_location.items()):
        out += f"; at {loc}: {WITHDRAWAL_LABELS[lw.kind].split(':')[0]}"
        if lw.kind == "bracket_fill":
            out += f" ({CEILING_LABELS[lw.ceiling]})"
    if strategy.ltcg_harvest:
        out += "; 0% gains harvest"
    if strategy.use_qcd and strategy.charitable_giving:
        out += "; giving as QCDs"
    return out


def describe_limits(limits: ConversionLimits) -> str:
    parts: list[str] = []
    if limits.bracket is not None:
        parts.append(f"under {CEILING_LABELS[limits.bracket]}")
    if limits.irmaa_tier is not None:
        parts.append(f"under IRMAA tier {limits.irmaa_tier}")
    if limits.aca_fpl_pct is not None:
        parts.append(f"under {limits.aca_fpl_pct}% of the poverty line (ACA MAGI)")
    elif limits.aca_cliff:
        parts.append("under the ACA cliff")
    if limits.aca_buffer_usd and (limits.aca_fpl_pct is not None or limits.aca_cliff):
        parts.append(f"with a ${limits.aca_buffer_usd:,} buffer")
    if limits.medicaid:
        parts.append("under the Medicaid line")
    if limits.max_per_year is not None:
        parts.append(f"at most {limits.max_per_year}/yr (today's $)")
    if limits.tax_from_taxable:
        parts.append("tax paid from taxable")
    return ", ".join(parts)


def add_conversion_targets(
    scenario: Scenario, accounts: list[Account], mixes: dict[str, dict[AssetClass, Decimal]]
) -> list[Account]:
    """A Roth IRA for each owner with pre-tax money and none of their own, when converting."""
    if scenario.strategy.roth_conversion.kind == "none":
        return accounts
    out = list(accounts)
    ids = {a.id for a in out}
    for owner, person in scenario.people.items():
        if any(isinstance(a, RothIra) and a.owner == owner for a in out):
            continue
        source = next(
            (a for a in out if a.owner == owner and isinstance(a, (TraditionalIra, EmployerPlan))),
            None,
        )
        if source is None:
            continue
        new_id = f"{owner}-roth-ira"
        while new_id in ids:
            new_id += "-2"
        ids.add(new_id)
        who = person.name or ("Spouse" if owner == "spouse" else "Taxpayer")
        out.append(RothIra(id=new_id, owner=owner, name=f"{who} Roth IRA (conversions)"))
        mixes[new_id] = dict(mixes[source.id])
    return out


def year_policy(
    strategy: StrategyPlan,
    rules: TaxRules,
    scenario: Scenario,
    status: FilingStatus | None = None,
    location_id: str | None = None,
) -> WithdrawalPolicy | None:
    """The withdrawal policy for a year; `status` is the year's filing status (single or QSS in
    survivor years), default the scenario's; `location_id` the profile in force (its own policy
    from `withdrawal_by_location` when it has one)."""
    w = strategy.withdrawal_by_location.get(location_id or "", strategy.withdrawal)
    if w.kind == "baseline":
        return None
    if w.kind == "proportional":
        return Proportional()
    if w.kind == "pretax_first":
        return PreTaxFirst()
    if w.kind == "cap_fill":
        # No percentage: nothing to protect, the baseline order (and the step default).
        if w.magi_cap_fpl_pct is None:
            return None
        return MagiCapFill(w.magi_cap_fpl_pct, w.magi_buffer_usd)
    if w.kind == "bracket_fill":
        return BracketFill(
            bracket_ceiling(w.ceiling, rules, status or scenario.filing_status),
            fill_beyond_need=w.fill_beyond_need,
        )
    raise ValueError("the tax-minimizing policy is resolved before the projection runs")


def aca_cap(strategy: StrategyPlan) -> tuple[int, int] | None:
    """The strategy's ACA MAGI cap as (% of the poverty line, buffer in dollars), for reporting
    headroom to it; None when it names none (the plain 400% cliff bool has its own line). With
    several (conversion limits, withdrawal policies) the lowest percentage is reported."""
    caps: list[tuple[int, int]] = []
    plan = strategy.roth_conversion
    if plan.kind != "none":
        if plan.limits.aca_fpl_pct is not None:
            caps.append((plan.limits.aca_fpl_pct, plan.limits.aca_buffer_usd))
        elif plan.kind == "fill_to_threshold" and plan.threshold == "aca_target":
            caps.append((plan.aca_target_fpl_pct, plan.limits.aca_buffer_usd))
    for w in (strategy.withdrawal, *strategy.withdrawal_by_location.values()):
        if w.magi_cap_fpl_pct is not None:
            caps.append((w.magi_cap_fpl_pct, w.magi_buffer_usd))
    return min(caps, key=lambda c: (c[0], -c[1])) if caps else None


def first_rmd_years(scenario: Scenario, rules: TaxRules) -> dict[str, int]:
    return {
        o: year_reaching(p.birth_date, rmd_applicable_age(rules, p.birth_date))
        for o, p in scenario.people.items()
    }


def year_conversion(
    scenario: Scenario,
    year: int,
    rules: TaxRules,
    rules_for: Callable[[int], TaxRules],
    accounts: list[Account],
    rmd_years: dict[str, int],
    irmaa_premium_rules: TaxRules | None = None,
    status: FilingStatus | None = None,
    alive: set[str] | None = None,
) -> ConversionSpec | None:
    """The year's conversion spec. `irmaa_premium_rules`: the rules of the premium year this
    year's MAGI sets, when someone is on Medicare then (an IRMAA-tier limit applies only then).
    `status` and `alive`: the year's filing status and the people still living (step 11)."""
    plan = scenario.strategy.roth_conversion
    if plan.kind == "none":
        return None
    if plan.kind == "schedule":
        if year not in plan.schedule and year not in plan.fill:
            return None
        owners = set(scenario.people) if alive is None else set(alive)
    else:
        start = plan.start_year if plan.start_year is not None else scenario.start_year
        if year < start:
            return None
        owners = {
            o
            for o in scenario.people
            if (alive is None or o in alive)
            and year <= (plan.end_year if plan.end_year is not None else rmd_years[o] - 1)
        }
    targets: dict[str, str] = {
        o: next(a.id for a in accounts if isinstance(a, RothIra) and a.owner == o)
        for o in owners
        if any(isinstance(a, RothIra) and a.owner == o for a in accounts)
    }
    sources = [a.id for a in accounts if isinstance(a, TraditionalIra) and a.owner in targets]
    sources += [
        a.id
        for a in accounts
        if isinstance(a, EmployerPlan)
        and a.owner in targets
        and not a.forces_pro_rata
        and a.separation_year is not None
        and a.separation_year <= year
    ]
    if not sources:
        return None
    status = status or scenario.filing_status
    label = plan.kind.replace("_", " ")
    index = (Decimal(1) + scenario.assumptions.inflation) ** (year - scenario.start_year)
    lim = plan.limits
    limits: list[Ceiling] = []
    if lim.bracket is not None:
        limits.append(bracket_ceiling(lim.bracket, rules, status))
    if lim.irmaa_tier is not None and irmaa_premium_rules is not None:
        limits.append(irmaa_ceiling(lim.irmaa_tier, irmaa_premium_rules, status))
    cliff_limits: list[Literal["aca", "medicaid"]] = []
    if lim.aca_cliff or lim.aca_fpl_pct is not None:
        cliff_limits.append("aca")
    if lim.medicaid:
        cliff_limits.append("medicaid")
    cap = cents(lim.max_per_year * index) if lim.max_per_year is not None else None

    def spec(
        amount: Decimal | None = None,
        *,
        ceiling: Ceiling | None = None,
        cliff: Literal["aca", "medicaid"] | None = None,
        fallback: Ceiling | None = None,
        fill_max: bool = False,
        aca_target_fpl_pct: int | None = None,
        label: str = label,
    ) -> ConversionSpec:
        if cap is not None:
            amount = cap if amount is None else min(amount, cap)
            fill_max = fill_max or (ceiling is None and cliff is None)
        return ConversionSpec(
            source_ids=tuple(sources),
            target_ids=targets,
            amount=amount,
            ceiling=ceiling,
            cliff=cliff,
            fallback=fallback,
            fill_max=fill_max,
            limits=tuple(limits),
            cliff_limits=tuple(cliff_limits),
            aca_fpl_pct=lim.aca_fpl_pct,
            aca_buffer_usd=lim.aca_buffer_usd,
            aca_target_fpl_pct=aca_target_fpl_pct,
            tax_from_taxable=lim.tax_from_taxable,
            tax_paid_from=plan.tax_paid_from,
            label=label,
        )

    if plan.kind == "schedule":
        level = plan.fill.get(year)
        fixed = plan.schedule.get(year)
        if level is None:
            return spec(fixed)
        if level == "max":
            return spec(fixed, fill_max=True, label=f"{label}: as much as the limits allow")
        return spec(
            fixed,
            ceiling=bracket_ceiling(level, rules, status),
            label=f"{label}: to {CEILING_LABELS[level]}",
        )
    if plan.kind == "fixed":
        return spec(cents(plan.amount * index))
    if plan.kind == "fill_to_bracket":
        return spec(ceiling=bracket_ceiling(plan.ceiling, rules, status))
    fallback = (
        bracket_ceiling(plan.fallback_ceiling, rules, status)
        if plan.fallback_ceiling is not None
        else None
    )
    if plan.threshold in ("irmaa_tier_1", "irmaa_tier_2"):
        lookback = rules.irmaa.magi_lookback_years.value or 0
        tier = 1 if plan.threshold == "irmaa_tier_1" else 2
        return spec(
            ceiling=irmaa_ceiling(tier, rules_for(year + lookback), status),
            label=f"{label}: {THRESHOLD_LABELS[plan.threshold]}",
        )
    aca_target = plan.aca_target_fpl_pct if plan.threshold == "aca_target" else None
    return spec(
        cliff="medicaid" if plan.threshold == "medicaid" else "aca",
        aca_target_fpl_pct=aca_target,
        fallback=fallback,
        label=f"{label}: {THRESHOLD_LABELS[plan.threshold]}"
        + (f" ({aca_target}%)" if aca_target is not None else ""),
    )


def year_qcds(scenario: Scenario, year: int, rules: TaxRules) -> dict[str, Decimal]:
    s = scenario.strategy
    if not (s.use_qcd and s.charitable_giving):
        return {}
    index = (Decimal(1) + scenario.assumptions.inflation) ** (year - scenario.start_year)
    left = cents(s.charitable_giving * index)
    limit = rules.distributions.qcd.annual_limit.value or ZERO
    out: dict[str, Decimal] = {}
    for owner in scenario.people:
        part = min(left, limit) if owner != list(scenario.people)[-1] else left
        out[owner] = part
        left -= part
    return out


__all__ = [
    "aca_cap",
    "add_conversion_targets",
    "describe",
    "describe_limits",
    "first_rmd_years",
    "year_conversion",
    "year_policy",
    "year_qcds",
]
