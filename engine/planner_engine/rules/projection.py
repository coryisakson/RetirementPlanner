"""Carry a verified rule year forward to a future year by an inflation assumption.

This is deliberately simple: every leaf flagged `indexed: true` has its money amounts multiplied by
`(1 + inflation) ** years` and rounded half-up to the precision of the source value; rates,
percentages, ages and statutory fixed amounts are copied unchanged. Every leaf in the result is
marked `projected_from=<base year>` and the rule set gets `status: projected`. No tax logic (IRS
rounding rules, sunsets, statutory caps) is applied here, with one exception: the SALT limit and
its phasedown threshold follow their statutory schedule (IRC 164(b)(7), `salt_schedule`), whose
parameters are rule values too.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pydantic import BaseModel

from planner_engine.rules.models import Leaf, PovertyGuidelines, SaltLimit, Strict, TaxRules

CENT = Decimal("0.01")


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


def salt_schedule(
    limit: Decimal,
    threshold: Decimal,
    increase: Decimal,
    reverts_in_year: int,
    reverted_limit: Decimal,
    base_year: int,
    target_year: int,
) -> tuple[Decimal, Decimal]:
    """IRC 164(b)(7): the applicable limitation amount and phasedown threshold for `target_year`
    from those of `base_year`. Each year before `reverts_in_year` both are (1 + increase) times
    the year before ("101 percent of the dollar amount in effect ... for the preceding calendar
    year"); from `reverts_in_year` the limit is `reverted_limit`. The threshold keeps rising
    ((B)(ii)(III) has no end year) but the phasedown no longer applies then. The statute sets no
    rounding, so each year is kept to the cent."""
    for year in range(base_year + 1, target_year + 1):
        threshold = (threshold * (1 + increase)).quantize(CENT, rounding=ROUND_HALF_UP)
        if year >= reverts_in_year:
            limit = reverted_limit
        else:
            limit = (limit * (1 + increase)).quantize(CENT, rounding=ROUND_HALF_UP)
    return limit, threshold


def _project_salt(base: SaltLimit, projected: SaltLimit, base_year: int, target: int) -> SaltLimit:
    params = (base.limit, base.phasedown_threshold, base.statutory_increase)
    rest = (base.reverts_in_year, base.reverted_limit)
    if any(leaf.value is None for leaf in params + rest):
        todo = (
            f"TODO(verify) the SALT schedule cannot be carried from {base_year} to {target}: "
            "a statutory parameter (limit, threshold, increase, reversion) is null"
        )
        null = {"value": None, "todo": todo}
        return projected.model_copy(
            update={
                "limit": projected.limit.model_copy(update=null),
                "phasedown_threshold": projected.phasedown_threshold.model_copy(update=null),
            }
        )
    assert base.limit.value is not None and base.phasedown_threshold.value is not None
    assert base.statutory_increase.value is not None and base.reverts_in_year.value is not None
    assert base.reverted_limit.value is not None
    limit, threshold = salt_schedule(
        base.limit.value,
        base.phasedown_threshold.value,
        base.statutory_increase.value,
        base.reverts_in_year.value,
        base.reverted_limit.value,
        base_year,
        target,
    )
    how = f"IRC 164(b)(7) schedule from {base_year}"
    return projected.model_copy(
        update={
            "limit": projected.limit.model_copy(update={"value": limit, "note": how}),
            "phasedown_threshold": projected.phasedown_threshold.model_copy(
                update={"value": threshold, "note": how}
            ),
        }
    )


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
    fed, itemized = projected.federal, projected.federal.itemized
    salt = _project_salt(rules.federal.itemized.salt, itemized.salt, rules.tax_year, target_year)
    return projected.model_copy(
        update={
            "federal": fed.model_copy(
                update={"itemized": itemized.model_copy(update={"salt": salt})}
            ),
            "tax_year": target_year,
            "status": "projected",
            "projected_from": rules.tax_year,
        }
    )
