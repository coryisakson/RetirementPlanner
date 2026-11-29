"""Carry a verified rule year forward to a future year by an inflation assumption.

This is deliberately simple: every leaf flagged `indexed: true` has its money amounts multiplied by
`(1 + inflation) ** years` and rounded half-up to the precision of the source value; rates,
percentages, ages and statutory fixed amounts are copied unchanged. Every leaf in the result is
marked `projected_from=<base year>` and the rule set gets `status: projected`. No tax logic (IRS
rounding rules, sunsets, statutory caps) is applied here.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pydantic import BaseModel

from planner_engine.rules.models import Leaf, PovertyGuidelines, Strict, TaxRules


def _scale(value: Any, factor: Decimal) -> Any:
    if isinstance(value, bool):
        return value
    if isinstance(value, Decimal):
        exp = value.as_tuple().exponent  # Money is finite, so this is an int
        exponent = min(exp, 0) if isinstance(exp, int) else 0
        return (value * factor).quantize(Decimal(1).scaleb(exponent), rounding=ROUND_HALF_UP)
    if isinstance(value, list):
        return [_scale(v, factor) for v in value]
    if isinstance(value, dict):
        return {k: _scale(v, factor) for k, v in value.items()}
    if isinstance(value, Strict):
        update = {
            name: _scale(getattr(value, name), factor)
            for name in type(value).model_fields
            if name not in type(value).UNSCALED
        }
        return value.model_copy(update=update)
    return value  # int, date, str, None


def _mark(node: Any, factor: Decimal, base_year: int, years: int) -> Any:
    if isinstance(node, Leaf):
        value = node.value
        if node.indexed and value is not None:
            value = _scale(value, factor)
        return node.model_copy(update={"value": value, "projected_from": base_year})
    if isinstance(node, BaseModel):
        update = {
            name: _mark(getattr(node, name), factor, base_year, years)
            for name in type(node).model_fields
        }
        if isinstance(node, PovertyGuidelines):
            update["guideline_year"] = node.guideline_year + years
        return node.model_copy(update=update)
    if isinstance(node, list):
        return [_mark(item, factor, base_year, years) for item in node]
    return node


def project_rules(rules: TaxRules, target_year: int, inflation: Decimal) -> TaxRules:
    """Return `rules` projected to `target_year` at annual `inflation` (e.g. Decimal("0.025"))."""
    if rules.status != "verified":
        raise ValueError("project from a verified rule year, not an already projected one")
    years = target_year - rules.tax_year
    if years <= 0:
        raise ValueError(f"target year {target_year} must be after {rules.tax_year}")
    if not Decimal(-1) < inflation < Decimal(1):
        raise ValueError("inflation must be a fraction such as 0.025")
    factor = (Decimal(1) + inflation) ** years
    projected: TaxRules = _mark(rules, factor, rules.tax_year, years)
    return projected.model_copy(
        update={"tax_year": target_year, "status": "projected", "projected_from": rules.tax_year}
    )
