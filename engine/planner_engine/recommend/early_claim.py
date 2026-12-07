"""Claim at 62 and reinvest vs spend directly: two projections of the same plan, side by side.

A (baseline) is the scenario with `ss_claim_early_reinvest` off: the plan's own claim ages, the
benefit spent. B is the same scenario with it on: everyone with a PIA claims at 62, the benefit net
of the tax it causes and of the earnings test is invested in its own account (`ss-reinvest`,
ring-fenced: drawn only after every other account), and spending comes from the other accounts.
Both are `project_fixed` runs; the scenario given is not changed.

The yardstick is the total portfolio (all accounts, year end, the reinvestment account included)
at the primary person's (the taxpayer's) ages 75, 85 and 95, nominal and real, and year by year.
B's reinvestment account balance is reported next to it as "of which reinvested Social Security".

Breakeven age: the first age at which B's total is at least A's, counting only the years from
the first one in which the two differ (until anyone claims, the plans are identical, which would
make every comparison "break even" at the first age). The age at which the baseline overtakes B
after B led is reported next to it, since that is when claiming later starts to win.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from planner_engine.accounts.models import SS_REINVEST_ID
from planner_engine.accounts.money import ZERO, Cents, SignedCents
from planner_engine.projection.models import ProjectionResult, Scenario
from planner_engine.projection.run import project_fixed
from planner_engine.recommend.search import resolved
from planner_engine.rules.models import TaxRules
from planner_engine.tax.common import Frozen

MILESTONE_AGES = (75, 85, 95)
CENT = Decimal("0.01")


class BalanceAt(Frozen):
    age: int  # the primary person's age
    nominal: SignedCents | None  # None: the plan ends before this age
    real: SignedCents | None
    # Of which the reinvested Social Security account (None: the plan ends before this age).
    reinvested: SignedCents | None = None
    reinvested_real: SignedCents | None = None


class EarlyClaimSide(Frozen):
    label: str
    balances: tuple[BalanceAt, ...]  # at 75, 85 and 95
    lifetime_federal_tax: Cents
    shortfall_years: tuple[int, ...]
    ending_balance: SignedCents


class EarlyClaimYear(Frozen):
    year: int
    age: int  # the primary person's age
    baseline: SignedCents  # A: total portfolio at year end
    early: SignedCents  # B
    difference: SignedCents  # B - A
    baseline_real: SignedCents
    early_real: SignedCents
    difference_real: SignedCents
    early_reinvested: SignedCents = ZERO  # B: the reinvestment account's balance, year end
    early_reinvested_real: SignedCents = ZERO


class EarlyClaimComparison(Frozen):
    baseline: EarlyClaimSide
    early: EarlyClaimSide
    years: tuple[EarlyClaimYear, ...]
    breakeven_age: int | None  # None: B is never at least A within the plan
    overtaken_age: int | None  # the first age the baseline is ahead again after B led
    note: str


def breakeven(ages: Sequence[int], a: Sequence[Decimal], b: Sequence[Decimal]) -> int | None:
    """The first age with `b >= a`, from the first age at which they differ."""
    start = next((i for i, (x, y) in enumerate(zip(a, b, strict=True)) if x != y), None)
    if start is None:
        return None
    return next((ages[i] for i in range(start, len(ages)) if b[i] >= a[i]), None)


def overtaken(ages: Sequence[int], a: Sequence[Decimal], b: Sequence[Decimal]) -> int | None:
    """The first age after `b` led (`b > a`) at which `a > b`."""
    led = False
    for i, age in enumerate(ages):
        if b[i] > a[i]:
            led = True
        elif led and a[i] > b[i]:
            return age
    return None


def _side(
    label: str, r: ProjectionResult, years: Sequence[EarlyClaimYear], early: bool
) -> EarlyClaimSide:
    by_age = {y.age: y for y in years}
    points = []
    for age in MILESTONE_AGES:
        y = by_age.get(age)
        points.append(
            BalanceAt(
                age=age,
                nominal=(y.early if early else y.baseline) if y else None,
                real=(y.early_real if early else y.baseline_real) if y else None,
                reinvested=(y.early_reinvested if early else ZERO) if y else None,
                reinvested_real=(y.early_reinvested_real if early else ZERO) if y else None,
            )
        )
    return EarlyClaimSide(
        label=label,
        balances=tuple(points),
        lifetime_federal_tax=r.summary.lifetime_federal_tax,
        shortfall_years=r.summary.shortfall_years,
        ending_balance=r.summary.ending_balance,
    )


def _money(x: Decimal) -> str:
    return f"${x:,.0f}"


def compare_early_claim(
    scenario: Scenario, verified_rules: Sequence[TaxRules]
) -> EarlyClaimComparison:
    if scenario.never_claim_social_security:
        raise ValueError(
            "Social Security is switched off (never claim): there is no benefit to claim at 62 "
            "and reinvest"
        )
    if not any(
        p.social_security is not None and p.social_security.pia_monthly is not None
        for p in scenario.people.values()
    ):
        raise ValueError(
            "no PIA is entered: claiming at 62 applies to a person with a PIA (not to a benefit "
            "already being received)"
        )
    base = resolved(scenario.model_copy(update={"ss_claim_early_reinvest": False}), verified_rules)
    early = base.model_copy(update={"ss_claim_early_reinvest": True})
    ra = project_fixed(base, verified_rules)
    rb = project_fixed(early, verified_rules)
    years = tuple(
        EarlyClaimYear(
            year=a.year,
            age=a.ages["taxpayer"],
            baseline=a.end_total,
            early=b.end_total,
            difference=b.end_total - a.end_total,
            baseline_real=(a.end_total / a.deflator).quantize(CENT),
            early_real=(b.end_total / b.deflator).quantize(CENT),
            difference_real=(b.end_total / b.deflator - a.end_total / a.deflator).quantize(CENT),
            early_reinvested=b.end_balances.get(SS_REINVEST_ID, ZERO),
            early_reinvested_real=(b.end_balances.get(SS_REINVEST_ID, ZERO) / b.deflator).quantize(
                CENT
            ),
        )
        for a, b in zip(ra.rows, rb.rows, strict=True)
    )
    ages = [y.age for y in years]
    a_total = [y.baseline for y in years]
    b_total = [y.early for y in years]
    even = breakeven(ages, a_total, b_total)
    over = overtaken(ages, a_total, b_total)
    side_a = _side("Baseline (spend directly)", ra, years, False)
    side_b = _side("Early claim & reinvest", rb, years, True)
    return EarlyClaimComparison(
        baseline=side_a,
        early=side_b,
        years=years,
        breakeven_age=even,
        overtaken_age=over,
        note=_note(side_a, side_b, even, over),
    )


def _note(a: EarlyClaimSide, b: EarlyClaimSide, even: int | None, over: int | None) -> str:
    parts = []
    for x, y in zip(a.balances, b.balances, strict=True):
        if x.nominal is None or y.nominal is None:
            parts.append(f"age {x.age}: n/a (the plan ends before it)")
        else:
            parts.append(
                f"age {x.age}: {_money(y.nominal)} claiming at 62 and reinvesting (of which "
                f"{_money(y.reinvested or ZERO)} reinvested Social Security) vs "
                f"{_money(x.nominal)} spending directly"
            )
    text = "Total portfolio, " + "; ".join(parts) + ". "
    text += (
        f"Lifetime federal tax {_money(b.lifetime_federal_tax)} vs "
        f"{_money(a.lifetime_federal_tax)}; shortfall years {len(b.shortfall_years)} vs "
        f"{len(a.shortfall_years)}. "
    )
    if even is None:
        text += "Claiming at 62 and reinvesting never reaches the baseline within the plan. "
    else:
        text += f"Breakeven: claiming at 62 and reinvesting is at or ahead from age {even}. "
    if over is not None:
        text += f"The baseline overtakes it at age {over}. "
    text += (
        "The reinvested benefit sits in its own account, drawn only after every other account "
        "(and then only for what they cannot cover). "
        "Benefits the earnings test withholds are lost (the recalculation at full retirement age "
        "is not modelled), so the early claim is shown conservatively."
    )
    return text


__all__ = [
    "BalanceAt",
    "EarlyClaimComparison",
    "EarlyClaimSide",
    "EarlyClaimYear",
    "breakeven",
    "compare_early_claim",
    "overtaken",
]
