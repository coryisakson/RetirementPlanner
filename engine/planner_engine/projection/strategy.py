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

from planner_engine.accounts.ages import year_reaching
from planner_engine.accounts.models import Account, EmployerPlan, RothIra, TraditionalIra
from planner_engine.accounts.money import ZERO, cents
from planner_engine.markets.returns import AssetClass
from planner_engine.projection.models import Scenario
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import rmd_applicable_age
from planner_engine.step import ConversionSpec
from planner_engine.strategies.ceilings import bracket_ceiling, irmaa_ceiling
from planner_engine.strategies.models import (
    CEILING_LABELS,
    THRESHOLD_LABELS,
    WITHDRAWAL_LABELS,
    StrategyPlan,
)
from planner_engine.strategies.withdrawal_order import (
    BracketFill,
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
    c = strategy.roth_conversion
    if c.kind == "fixed":
        out += f"; Roth conversions {c.amount}/yr"
    elif c.kind == "fill_to_bracket":
        out += f"; Roth conversions to {CEILING_LABELS[c.ceiling]}"
    elif c.kind == "fill_to_threshold":
        out += f"; Roth conversions to {THRESHOLD_LABELS[c.threshold]}"
    if strategy.ltcg_harvest:
        out += "; 0% gains harvest"
    if strategy.use_qcd and strategy.charitable_giving:
        out += "; giving as QCDs"
    return out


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
    strategy: StrategyPlan, rules: TaxRules, scenario: Scenario
) -> WithdrawalPolicy | None:
    w = strategy.withdrawal
    if w.kind == "baseline":
        return None
    if w.kind == "proportional":
        return Proportional()
    if w.kind == "pretax_first":
        return PreTaxFirst()
    if w.kind == "bracket_fill":
        return BracketFill(
            bracket_ceiling(w.ceiling, rules, scenario.filing_status),
            fill_beyond_need=w.fill_beyond_need,
        )
    raise ValueError("the tax-minimizing policy is resolved before the projection runs")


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
) -> ConversionSpec | None:
    plan = scenario.strategy.roth_conversion
    if plan.kind == "none":
        return None
    start = plan.start_year if plan.start_year is not None else scenario.start_year
    if year < start:
        return None
    owners = {
        o
        for o in scenario.people
        if year <= (plan.end_year if plan.end_year is not None else rmd_years[o] - 1)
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
    status = scenario.filing_status
    label = plan.kind.replace("_", " ")
    if plan.kind == "fixed":
        index = (Decimal(1) + scenario.assumptions.inflation) ** (year - scenario.start_year)
        return ConversionSpec(
            source_ids=tuple(sources),
            target_ids=targets,
            amount=cents(plan.amount * index),
            label=label,
        )
    if plan.kind == "fill_to_bracket":
        return ConversionSpec(
            source_ids=tuple(sources),
            target_ids=targets,
            ceiling=bracket_ceiling(plan.ceiling, rules, status),
            label=label,
        )
    fallback = (
        bracket_ceiling(plan.fallback_ceiling, rules, status)
        if plan.fallback_ceiling is not None
        else None
    )
    if plan.threshold in ("irmaa_tier_1", "irmaa_tier_2"):
        lookback = rules.irmaa.magi_lookback_years.value or 0
        tier = 1 if plan.threshold == "irmaa_tier_1" else 2
        return ConversionSpec(
            source_ids=tuple(sources),
            target_ids=targets,
            ceiling=irmaa_ceiling(tier, rules_for(year + lookback), status),
            label=f"{label}: {THRESHOLD_LABELS[plan.threshold]}",
        )
    return ConversionSpec(
        source_ids=tuple(sources),
        target_ids=targets,
        cliff="aca" if plan.threshold == "aca_cliff" else "medicaid",
        fallback=fallback,
        label=f"{label}: {THRESHOLD_LABELS[plan.threshold]}",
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
    "add_conversion_targets",
    "describe",
    "first_rmd_years",
    "year_conversion",
    "year_policy",
    "year_qcds",
]
