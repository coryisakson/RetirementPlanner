"""Income ceilings for bracket fill, Roth conversions and gain harvesting, and the search that
finds the largest amount staying under one.

A `Ceiling` is a metric of the year's return and the last dollar allowed on it:
- ordinary taxable income (Form 1040 line 15 less the qualified dividends and net capital gain
  taxed in the QDCG worksheet) up to the top of a bracket, or 0 for "the deduction";
- taxable income (line 15), e.g. the top of the 0% gains bracket;
- a cliff MAGI: IRMAA (the last MAGI in a tier, from the premium year's table), ACA (the subsidy
  cliff) or Medicaid (the adult-group line), each with its own MAGI definition.

The dollar edges come from the rule tables of the year (projected years are indexed); nothing
here holds a threshold of its own.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import ROUND_FLOOR, Decimal
from typing import Literal

from planner_engine.cliffs.irmaa import last_magi_in_tier, tier_table
from planner_engine.cliffs.magi import aca_magi, irmaa_magi, magi_inputs, medicaid_magi
from planner_engine.rules.models import FilingStatus, IrmaaTier, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.strategies.models import CEILING_LABELS, BracketCeiling
from planner_engine.tax.common import ZERO, Frozen, need, positive
from planner_engine.tax.federal import TaxResult
from planner_engine.tax.inputs import TaxInput

Metric = Literal[
    "ordinary_taxable_income", "taxable_income", "magi_irmaa", "magi_aca", "magi_medicaid"
]
METRIC_LABELS: dict[Metric, str] = {
    "ordinary_taxable_income": "ordinary taxable income",
    "taxable_income": "taxable income",
    "magi_irmaa": "IRMAA MAGI",
    "magi_aca": "ACA MAGI",
    "magi_medicaid": "Medicaid MAGI",
}


class Ceiling(Frozen):
    metric: Metric
    limit: Decimal  # the last allowed value (inclusive), whole dollars
    label: str
    rule: str  # where the limit comes from


def metric_value(metric: Metric, tax_input: TaxInput, tax: TaxResult) -> Decimal:
    if metric == "taxable_income":
        return tax.taxable_income
    if metric == "ordinary_taxable_income":
        preferential = tax_input.qualified_dividends + tax.capital_gains.net_capital_gain
        return positive(tax.taxable_income - min(tax.taxable_income, preferential))
    m = magi_inputs(tax_input, tax)
    if metric == "magi_irmaa":
        return irmaa_magi(m).amount
    if metric == "magi_aca":
        return aca_magi(m).amount
    return medicaid_magi(m).amount


def bracket_ceiling(key: BracketCeiling, rules: TaxRules, status: FilingStatus) -> Ceiling:
    """Ordinary taxable income at the top of the named bracket (0 for "deduction")."""
    if key == "deduction":
        return Ceiling(
            metric="ordinary_taxable_income",
            limit=ZERO,
            label=CEILING_LABELS[key],
            rule="federal.standard_deduction + federal.senior_deduction (taxable income 0)",
        )
    rate = Decimal(key.removeprefix("bracket_")) / 100
    brackets = need(
        rules.federal.ordinary_brackets,
        "federal.ordinary_brackets",
        rules.tax_year,
        "federal_income_tax",
    ).get(status)
    for i, b in enumerate(brackets):
        if b.rate == rate and i + 1 < len(brackets):
            return Ceiling(
                metric="ordinary_taxable_income",
                limit=brackets[i + 1].over,
                label=f"{CEILING_LABELS[key]} ({rules.tax_year})",
                rule=f"federal.ordinary_brackets.{status.value}[{i + 1}].over",
            )
    raise ValueError(f"{rules.tax_year}: no {rate:%} bracket with a top for {status.value}")


def ltcg_zero_ceiling(rules: TaxRules, status: FilingStatus) -> Ceiling:
    table = need(
        rules.federal.ltcg_qd_brackets,
        "federal.ltcg_qd_brackets",
        rules.tax_year,
        "federal_income_tax",
    ).get(status)
    return Ceiling(
        metric="taxable_income",
        limit=table[1].over,
        label=f"top of the 0% gains bracket ({rules.tax_year})",
        rule=f"federal.ltcg_qd_brackets.{status.value}[1].over",
    )


def irmaa_ceiling(
    tier: int, premium_rules: TaxRules, status: FilingStatus, mfs_lived_with_spouse: bool = False
) -> Ceiling:
    """The last MAGI below IRMAA tier `tier` (1 = no surcharge) in the premium year's table."""
    check_runnable(premium_rules, [Feature.IRMAA])
    table = tier_table(status, mfs_lived_with_spouse)
    assert premium_rules.irmaa.tiers.value is not None
    tiers: list[IrmaaTier] = getattr(premium_rules.irmaa.tiers.value, table)
    last = last_magi_in_tier(tiers, tier - 1)
    if last is None:
        raise ValueError(f"IRMAA has no tier {tier}")
    return Ceiling(
        metric="magi_irmaa",
        limit=last,
        label=f"last MAGI under IRMAA tier {tier} ({table}, premiums {premium_rules.tax_year})",
        rule=f"irmaa.tiers.{table}[{tier}].magi_from",
    )


def _floor(x: Decimal) -> int:
    return int(x.to_integral_value(rounding=ROUND_FLOOR))


def largest_within(
    value: Callable[[int], Decimal], limit: Decimal, hi: Decimal, *, max_evals: int = 60
) -> int:
    """The largest whole-dollar x in [0, hi] with value(x) <= limit, for a non-decreasing value.

    Returns 0 when value(0) is already over. Secant guesses inside the bracket, with a bisection
    after two moves on the same side, so a kinked value (Social Security taxability, the senior
    deduction phase-out) still converges in a few evaluations.
    """
    top = _floor(hi)
    if top <= 0:
        return 0
    lo, v_lo = 0, value(0)
    if v_lo > limit:
        return 0
    v_top = value(top)
    if v_top <= limit:
        return top
    up, v_up = top, v_top
    side, streak = 0, 0
    for _ in range(max_evals):
        if up - lo <= 1:
            break
        if streak < 2 and v_up > v_lo:
            guess = lo + _floor((limit - v_lo) * (up - lo) / (v_up - v_lo))
        else:
            guess = (lo + up) // 2
        guess = min(max(guess, lo + 1), up - 1)
        v = value(guess)
        new_side = 1 if v <= limit else -1
        streak = streak + 1 if new_side == side else 1
        side = new_side
        if v <= limit:
            lo, v_lo = guess, v
        else:
            up, v_up = guess, v
    return lo


def largest_ok(ok: Callable[[int], bool], hi: Decimal, *, max_evals: int = 60) -> int:
    """The largest whole-dollar x in [0, hi] with ok(x), for a predicate true up to a point
    (ok(0) is assumed). Tries `hi` first, then bisects."""
    top = _floor(hi)
    if top <= 0:
        return 0
    if ok(top):
        return top
    lo, up = 0, top
    for _ in range(max_evals):
        if up - lo <= 1:
            break
        mid = (lo + up) // 2
        if ok(mid):
            lo = mid
        else:
            up = mid
    return lo


__all__ = [
    "METRIC_LABELS",
    "Ceiling",
    "Metric",
    "bracket_ceiling",
    "irmaa_ceiling",
    "largest_ok",
    "largest_within",
    "ltcg_zero_ceiling",
    "metric_value",
]
