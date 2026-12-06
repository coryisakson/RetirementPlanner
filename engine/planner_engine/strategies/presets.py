"""One-click ACA cliff strategies: named `StrategyPlan`s built from the cap primitives
(`cap_fill` withdrawals, `fill_to_threshold` with an ACA target, conversion limits), plus the
law flags a preset needs. Every cap preset keeps a safety buffer under the line (the near-cliff
margin), so the plan never lands on the exact dollar.
"""

from __future__ import annotations

from pydantic import Field

from planner_engine.strategies.models import (
    ConversionLimits,
    RothConversionPlan,
    StrategyPlan,
    WithdrawalStrategy,
)
from planner_engine.tax.common import Frozen

ACA_BUFFER_USD = 5_000


class StrategyPreset(Frozen):
    key: str
    label: str
    description: str
    strategy: StrategyPlan
    # Scenario `law` fields the preset turns on (applied by the caller; the strategy alone
    # cannot carry them).
    law: dict[str, bool] = Field(default_factory=dict)


def _cap_strategy(fpl_pct: int) -> StrategyPlan:
    return StrategyPlan(
        withdrawal=WithdrawalStrategy(
            kind="cap_fill", magi_cap_fpl_pct=fpl_pct, magi_buffer_usd=ACA_BUFFER_USD
        ),
        roth_conversion=RothConversionPlan(
            kind="fill_to_threshold",
            threshold="aca_target",
            aca_target_fpl_pct=fpl_pct,
            limits=ConversionLimits(aca_fpl_pct=fpl_pct, aca_buffer_usd=ACA_BUFFER_USD),
        ),
    )


PRESETS: tuple[StrategyPreset, ...] = (
    StrategyPreset(
        key="no_cap_baseline",
        label="No ACA cap (today's default)",
        description="Baseline withdrawal order, no Roth conversions, no MAGI cap.",
        strategy=StrategyPlan(),
    ),
    StrategyPreset(
        key="aca_400",
        label="Stay under the ACA 400% line",
        description=(
            "Keeps ACA MAGI under 400% of the poverty line less a $5,000 buffer: cash, taxable "
            "and pre-tax money up to the cap, then Roth, and conversions fill the room left."
        ),
        strategy=_cap_strategy(400),
    ),
    StrategyPreset(
        key="aca_250_csr",
        label="Stay under the 250% CSR line",
        description=(
            "Same as the 400% preset at 250% of the poverty line less a $5,000 buffer. Keeps "
            "silver-plan cost-sharing reductions; modelled as an AV-based patient share of "
            "medical spending, not actual claims."
        ),
        strategy=_cap_strategy(250),
        law={"aca_cost_sharing": True},
    ),
    StrategyPreset(
        key="convert_early_shift",
        label="Convert early, then stay under the 400% line",
        description=(
            "Aggressive Roth conversions (to the top of the 24% bracket) in years with no ACA "
            "plan, even where MAGI would pass the cap, then cap-fill withdrawals and conversions "
            "held under 400% of the poverty line less a $5,000 buffer in ACA years."
        ),
        strategy=StrategyPlan(
            withdrawal=WithdrawalStrategy(
                kind="cap_fill", magi_cap_fpl_pct=400, magi_buffer_usd=ACA_BUFFER_USD
            ),
            roth_conversion=RothConversionPlan(
                kind="fill_to_threshold",
                threshold="aca_target",
                aca_target_fpl_pct=400,
                fallback_ceiling="bracket_24",
                limits=ConversionLimits(aca_fpl_pct=400, aca_buffer_usd=ACA_BUFFER_USD),
            ),
        ),
    ),
)


def get_preset(key: str) -> StrategyPreset:
    for p in PRESETS:
        if p.key == key:
            return p
    raise KeyError(key)


__all__ = ["ACA_BUFFER_USD", "PRESETS", "StrategyPreset", "get_preset"]
