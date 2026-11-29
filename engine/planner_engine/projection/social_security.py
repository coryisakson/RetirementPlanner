"""Social Security old-age benefit for a claiming age, from a user-entered PIA.

Rules (`social_security.claiming`, 20 CFR 404.409 / 404.410 / 404.313):
- A person reaches an age on the day before the birthday (20 CFR 404.102).
- Full retirement age (FRA) by birth date; benefits are unreduced from the month FRA is reached.
- Entitlement before FRA is reduced 5/9 of 1% for each of the first 36 months before the FRA
  month and 5/12 of 1% for each further month.
- Each month of delay after the FRA month, up to the month age 70 is reached, adds the cohort's
  delayed retirement credit (2/3 of 1% per month for births after January 1, 1943).

Engine conventions (not rule values):
- Entitlement before FRA starts with the first month the person is the claim age for the whole
  month (the month the age is reached if it is reached on the 1st, else the next month). At or
  after FRA it starts with the month the claim age is reached.
- The PIA is in start-year dollars and rises each later year by the inflation assumption (the
  COLA stand-in). Benefits count in the year of the month they are for, not the month paid.
- SSA's rounding down to the dime and dollar, the earnings test, spousal, survivor and family
  maximum benefits are not modelled.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from planner_engine.accounts.ages import add_years_months
from planner_engine.accounts.money import ZERO, Cents, cents
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import Frozen, TraceEntry, show


class ClaimAdjustment(Frozen):
    full_retirement_age: tuple[int, int]  # years, months
    fra_month: tuple[int, int]  # (year, month) FRA is reached
    entitlement_month: tuple[int, int]  # first month of benefits
    reduction_months: int
    credit_months: int
    factor: Decimal  # share of the PIA paid
    rules: dict[str, str]


def _attained(birth_date: date, years: int, months: int) -> date:
    return add_years_months(birth_date, years, months) - timedelta(days=1)


def _index(d: date) -> int:
    return d.year * 12 + d.month - 1


def _month(index: int) -> tuple[int, int]:
    return index // 12, index % 12 + 1


def claim_adjustment(
    birth_date: date, claim_years: int, claim_months: int, rules: TaxRules
) -> ClaimAdjustment:
    check_runnable(rules, [Feature.SS_CLAIMING])
    c = rules.social_security.claiming
    earliest = c.earliest_age.value
    fra_table = c.full_retirement_age.value
    reduction = c.early_reduction.value
    credits = c.delayed_credit.value
    end_age = c.delayed_credit_end_age.value
    assert earliest is not None and fra_table is not None and reduction is not None
    assert credits is not None and end_age is not None
    if (claim_years, claim_months) < (earliest, 0):
        raise ValueError(f"claim age {claim_years}y{claim_months}m is under {earliest}")

    fra = next(f for f in fra_table if f.covers(birth_date))
    fra_index = _index(_attained(birth_date, fra.years, fra.months))
    claim_on = _attained(birth_date, claim_years, claim_months)
    claim_index = _index(claim_on)
    rules_used = {
        "social_security.claiming.full_retirement_age": f"{fra.years}y{fra.months}m",
    }
    reduction_months = credit_months = 0
    factor = Decimal(1)
    if (claim_years, claim_months) < (fra.years, fra.months):
        # reduced benefits: the first month the person is the claim age throughout
        entitlement = min(claim_index if claim_on.day == 1 else claim_index + 1, fra_index)
    else:
        entitlement = claim_index
    if entitlement < fra_index:
        reduction_months = fra_index - entitlement
        first = min(reduction_months, reduction.first_months)
        factor -= first * reduction.first_rate_per_month.rate
        factor -= (reduction_months - first) * reduction.later_rate_per_month.rate
        rules_used["social_security.claiming.early_reduction"] = show(reduction)
    elif entitlement > fra_index:
        cohort = next((d for d in credits if d.covers(birth_date)), None)
        if cohort is None:
            raise ValueError(
                f"no delayed retirement credit row for birth date {birth_date}; enter the "
                "benefit already being received instead"
            )
        end_index = _index(_attained(birth_date, end_age, 0))
        credit_months = max(min(entitlement, end_index) - fra_index, 0)
        factor += credit_months * cohort.credit_per_month.rate
        rules_used["social_security.claiming.delayed_credit"] = show(cohort.credit_per_month)
        rules_used["social_security.claiming.delayed_credit_end_age"] = show(end_age)
    return ClaimAdjustment(
        full_retirement_age=(fra.years, fra.months),
        fra_month=_month(fra_index),
        entitlement_month=_month(entitlement),
        reduction_months=reduction_months,
        credit_months=credit_months,
        factor=factor,
        rules=rules_used,
    )


class BenefitYear(Frozen):
    owner: str
    annual: Cents
    monthly: Cents
    months: int
    trace: TraceEntry


def benefit_for_year(
    owner: str,
    year: int,
    start_year: int,
    inflation: Decimal,
    *,
    birth_date: date,
    pia_monthly: Decimal | None,
    claim_years: int,
    claim_months: int,
    current_monthly_benefit: Decimal | None,
    rules: TaxRules,
) -> BenefitYear:
    """One person's benefits for `year`, in nominal dollars."""
    index = (Decimal(1) + inflation) ** (year - start_year)
    if current_monthly_benefit is not None:
        monthly = cents(current_monthly_benefit * index)
        return BenefitYear(
            owner=owner,
            annual=monthly * 12,
            monthly=monthly,
            months=12,
            trace=TraceEntry(
                step=f"social_security_{owner}",
                description=f"{owner}: benefit already being received, indexed by inflation",
                lines={
                    "start_year_monthly": current_monthly_benefit,
                    "index": index,
                    "monthly": monthly,
                    "months": Decimal(12),
                    "annual": monthly * 12,
                },
            ),
        )
    assert pia_monthly is not None
    adj = claim_adjustment(birth_date, claim_years, claim_months, rules)
    ent_year, ent_month = adj.entitlement_month
    months = 0 if year < ent_year else (12 if year > ent_year else 13 - ent_month)
    monthly = cents(pia_monthly * index * adj.factor) if months else ZERO
    annual = monthly * months
    return BenefitYear(
        owner=owner,
        annual=annual,
        monthly=monthly,
        months=months,
        trace=TraceEntry(
            step=f"social_security_{owner}",
            description=(
                f"{owner}: claim at {claim_years}y{claim_months}m, FRA "
                f"{adj.full_retirement_age[0]}y{adj.full_retirement_age[1]}m reached "
                f"{adj.fra_month[0]}-{adj.fra_month[1]:02d}; benefits from "
                f"{ent_year}-{ent_month:02d}; PIA x inflation index x claiming factor x months"
            ),
            rules=adj.rules,
            lines={
                "pia_start_year": pia_monthly,
                "index": index,
                "reduction_months": Decimal(adj.reduction_months),
                "credit_months": Decimal(adj.credit_months),
                "factor": adj.factor,
                "monthly": monthly,
                "months": Decimal(months),
                "annual": annual,
            },
        ),
    )
