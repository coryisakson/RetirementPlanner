"""Strategy settings saved with a scenario (`Scenario.strategy`).

The defaults reproduce the engine before strategies existed: baseline withdrawal order, no Roth
conversions, no gain harvesting, no QCDs. A saved plan without a `strategy` section therefore
projects exactly as before.

Ceilings are named by rule-table position, never by dollar amount: `"deduction"` is taxable
income of zero (the standard deduction plus the senior deduction, the 0% "bracket"),
`"bracket_12"` the top of the 12% bracket for the year's filing status, and so on. The dollar edge
is read from `rules/<year>.yaml` for each year (projected years are inflation-indexed).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import ZERO, Cents, Share
from planner_engine.tax.common import Frozen

WithdrawalKind = Literal[
    "baseline", "proportional", "pretax_first", "bracket_fill", "cap_fill", "tax_minimizing"
]
BracketCeiling = Literal[
    "deduction", "bracket_10", "bracket_12", "bracket_22", "bracket_24", "bracket_32", "bracket_35"
]
BRACKET_CEILINGS: tuple[BracketCeiling, ...] = (
    "deduction",
    "bracket_10",
    "bracket_12",
    "bracket_22",
    "bracket_24",
    "bracket_32",
    "bracket_35",
)
ConversionKind = Literal["none", "fixed", "fill_to_bracket", "fill_to_threshold", "schedule"]
Threshold = Literal["irmaa_tier_1", "irmaa_tier_2", "aca_cliff", "aca_target", "medicaid"]
# A schedule year's fill level: to a bracket top, or "max" (as much as the limits allow).
FillLevel = BracketCeiling | Literal["max"]
FILL_LEVELS: tuple[FillLevel, ...] = (*BRACKET_CEILINGS, "max")

WITHDRAWAL_LABELS: dict[WithdrawalKind, str] = {
    "baseline": "Baseline order: cash, taxable, pre-tax, Roth",
    "proportional": "Proportional: every account pro rata to its balance",
    "pretax_first": "Pre-tax first (401(k)/IRA bridge), then taxable, then Roth",
    "bracket_fill": "Bracket fill: pre-tax up to a ceiling, then taxable, then Roth",
    "cap_fill": "ACA cap fill: cash, then taxable and pre-tax up to the MAGI cap, then Roth",
    "tax_minimizing": "Tax-minimizing: run candidate policies and keep the lowest cost",
}
CEILING_LABELS: dict[BracketCeiling, str] = {
    "deduction": "standard + senior deduction (taxable income 0)",
    "bracket_10": "top of the 10% bracket",
    "bracket_12": "top of the 12% bracket",
    "bracket_22": "top of the 22% bracket",
    "bracket_24": "top of the 24% bracket",
    "bracket_32": "top of the 32% bracket",
    "bracket_35": "top of the 35% bracket",
}
THRESHOLD_LABELS: dict[Threshold, str] = {
    "irmaa_tier_1": "stay under IRMAA tier 1 (premiums two years later)",
    "irmaa_tier_2": "stay under IRMAA tier 2 (premiums two years later)",
    "aca_cliff": "stay under the ACA subsidy cliff (ACA years only)",
    "aca_target": "stay under a chosen share of the poverty line for ACA (ACA years only)",
    "medicaid": "stay under the Medicaid income line (Medicaid years only)",
}


class WithdrawalStrategy(Frozen):
    """Which accounts pay the year's spending need (the spending plan decides how much)."""

    kind: WithdrawalKind = "baseline"
    # bracket_fill: pre-tax money is drawn until ordinary taxable income reaches this ceiling.
    ceiling: BracketCeiling = "bracket_12"
    # bracket_fill: in years with no RMD, draw pre-tax up to the ceiling even past the need (the
    # surplus is deposited to cash or taxable): "drawing pre-tax down earlier".
    fill_beyond_need: bool = False
    # cap_fill: the year's ACA MAGI is kept at or under this share of the poverty line less
    # `magi_buffer_usd` (250 = the CSR line, 400 = the subsidy cliff), in years with ACA coverage.
    # Cash and Roth money come first or last as needed; the need beyond them is a shortfall, never
    # an overrun. No percentage: the baseline order. On any other kind the cap is only reported
    # against (headroom, over-cap years); tax_minimizing reads it as the cap its search holds
    # every candidate to.
    magi_cap_fpl_pct: Annotated[int, Field(ge=100, le=800)] | None = None
    magi_buffer_usd: Annotated[int, Field(ge=0)] = 0


class ConversionLimits(Frozen):
    """Constraints every year's conversion must meet, whatever the conversion kind. Each one
    caps the year's amount at the largest whole dollar that keeps it (the step re-runs the year
    for each trial amount, so the withdrawals paying the conversion's tax count too).

    - bracket: ordinary taxable income at or under the top of this bracket.
    - irmaa_tier: IRMAA MAGI at or under the last dollar below this tier (1 = no surcharge), in
      the tier table of the premium year the MAGI sets (lookback, 2 years); only in years whose
      premium year has someone on Medicare.
    - aca_cliff / medicaid: MAGI at or under the ACA subsidy cliff / the Medicaid line, in years
      the cliff applies.
    - aca_fpl_pct: ACA MAGI at or under this percentage of the federal poverty line (250 = the CSR
      line, 400 = the subsidy cliff), in years with ACA coverage. It wins over `aca_cliff`.
    - aca_buffer_usd: a safety margin taken off the ACA target (the cliff or `aca_fpl_pct`), so the
      effective target is `aca_fpl_pct`% x FPL - `aca_buffer_usd`.
    - max_per_year: start-year dollars, inflation-indexed.
    - tax_from_taxable: the conversion may not raise the year's withdrawals from retirement
      accounts (IRAs and plans), nor the year's shortfall: its tax is paid from cash and
      taxable accounts only.
    """

    bracket: BracketCeiling | None = None
    irmaa_tier: Annotated[int, Field(ge=1, le=5)] | None = None
    aca_cliff: bool = False
    aca_fpl_pct: Annotated[int, Field(ge=100, le=800)] | None = None
    aca_buffer_usd: Annotated[int, Field(ge=0)] = 0
    medicaid: bool = False
    max_per_year: Cents | None = None
    tax_from_taxable: bool = False

    @property
    def active(self) -> bool:
        return self != ConversionLimits()


class RothConversionPlan(Frozen):
    """Roth conversions from pre-tax money (traditional IRAs, and the pre-tax part of a plan the
    owner has left) into the owner's Roth IRA, after the year's RMDs.

    - fixed: `amount` start-year dollars a year (inflation-indexed), capped at what is there.
    - fill_to_bracket: convert until ordinary taxable income reaches `ceiling`.
    - fill_to_threshold: convert until the MAGI for `threshold` reaches its last dollar; in years
      the threshold does not apply (no ACA coverage, no Medicaid test) convert to
      `fallback_ceiling`, or nothing when it is None. `aca_target` converts up to
      `aca_target_fpl_pct`% of the poverty line (less the limits' `aca_buffer_usd`); 400 is the
      same line as `aca_cliff`.
    - schedule: `schedule` nominal dollars in each listed year (the optimizer's output, "apply to
      plan"); a year in `fill` converts to that level instead (capped by `schedule` when listed
      in both). Years in neither convert nothing.
    Years: `start_year` to `end_year` inclusive; by default from the scenario start to the year
    before each owner's first RMD year (the owner's own RMD age from the rules table). A schedule
    runs in exactly its listed years.
    `limits` cap every year's conversion, for any kind.
    """

    kind: ConversionKind = "none"
    amount: Cents = ZERO
    ceiling: BracketCeiling = "bracket_22"
    threshold: Threshold = "irmaa_tier_1"
    aca_target_fpl_pct: Annotated[int, Field(ge=100, le=800)] = 400
    # Who pays the conversion's tax in a year a person works: extra withdrawals, or this year's
    # leftover (spending money) before anything is spent; withdrawals cover only what is short.
    tax_paid_from: Literal["withdrawals", "leftover"] = "withdrawals"
    fallback_ceiling: BracketCeiling | None = None
    start_year: int | None = None
    end_year: int | None = None
    schedule: dict[int, Cents] = Field(default_factory=dict)
    fill: dict[int, FillLevel] = Field(default_factory=dict)
    limits: ConversionLimits = ConversionLimits()

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.kind == "fixed" and self.amount <= 0:
            raise ValueError("a fixed Roth conversion needs a positive amount")
        if (
            self.start_year is not None
            and self.end_year is not None
            and self.end_year < self.start_year
        ):
            raise ValueError("Roth conversion end_year is before start_year")
        return self


class StrategyPlan(Frozen):
    withdrawal: WithdrawalStrategy = WithdrawalStrategy()
    roth_conversion: RothConversionPlan = RothConversionPlan()
    # Realize long-term gains in taxable accounts (sell and buy back, raising basis) while the
    # year's federal tax, ACA credit, Medicaid status and IRMAA tier do not change: the 0% gains
    # bracket used on purpose.
    ltcg_harvest: bool = False
    # Charitable giving already inside `spending.annual` (start-year dollars, indexed). With
    # `use_qcd` it is paid as qualified charitable distributions from IRAs (70½+, annual limit
    # per owner), which count toward the IRA RMD and stay out of AGI.
    charitable_giving: Cents = ZERO
    use_qcd: bool = False
    # For comparing strategies: tax assumed on pre-tax money left at the end of the horizon
    # (heirs or a final liquidation). 0 = count only the tax paid inside the horizon.
    terminal_tax_rate: Annotated[Share, Field(le=Decimal("0.6"))] = ZERO
    # Step 12b: a withdrawal policy per location profile id, used in the years that location is
    # in force (others use `withdrawal`). Empty: `withdrawal` every year, as before.
    withdrawal_by_location: dict[str, WithdrawalStrategy] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _no_search_by_location(self) -> Self:
        if any(w.kind == "tax_minimizing" for w in self.withdrawal_by_location.values()):
            raise ValueError("a location's withdrawal policy must be a fixed policy")
        return self


__all__ = [
    "BRACKET_CEILINGS",
    "CEILING_LABELS",
    "FILL_LEVELS",
    "THRESHOLD_LABELS",
    "WITHDRAWAL_LABELS",
    "BracketCeiling",
    "ConversionKind",
    "ConversionLimits",
    "FillLevel",
    "RothConversionPlan",
    "StrategyPlan",
    "Threshold",
    "WithdrawalKind",
    "WithdrawalStrategy",
]
