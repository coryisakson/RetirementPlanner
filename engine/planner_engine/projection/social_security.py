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
- Survivor benefits (step 11): `survivor_benefit_for_year`. SSA's rounding down to the dime and
  dollar, spousal and family maximum benefits are not modelled.
- The earnings test (`earnings_test`) is applied only while the plan's "claim at 62 and reinvest"
  setting is on. v1 simplification: withheld benefits are lost; the recalculation at FRA that
  credits the withheld months is not modelled, so the result is conservative.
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
    index: Decimal | None = None,
) -> BenefitYear:
    """One person's benefits for `year`, in nominal dollars. `index` (step 12) is a path's
    price index for the year; None: `(1 + inflation) ** years`."""
    if index is None:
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


class EarningsTestResult(Frozen):
    withheld: Cents
    trace: TraceEntry


def earnings_test(
    owner: str,
    year: int,
    *,
    birth_date: date,
    wages: Decimal,
    monthly: Decimal,
    months: int,
    rules: TaxRules,
) -> EarningsTestResult:
    """Benefits withheld in `year` under the Social Security earnings test (20 CFR 404.415,
    404.430), from the person's gross `wages` for the year and the benefit paid (`monthly` for
    `months`, the last months of the year).

    Before the year the full retirement age (FRA) is reached: $1 withheld per $2 of wages over the
    annual exempt amount. In the FRA year: $1 per $3 over the higher amount, counting only wages
    before the month of FRA, approximated as the share of the year before that month (`(month -
    1) / 12`) times the year's wages; the exempt amount is not prorated. No test from the FRA
    year's later months on. Withholding cannot exceed the benefits for the months the test covers.
    Both amounts are rule values (`social_security.earnings_test_exempt`, indexed).

    v1 simplification: withheld benefits are lost. SSA's recalculation at FRA that credits the
    withheld months is not modelled, so the result is conservative."""
    exempt = rules.social_security.earnings_test_exempt.value
    assert exempt is not None
    fra_year, fra_month = claim_adjustment(birth_date, 62, 0, rules).fra_month
    used = {"social_security.earnings_test_exempt": show(exempt)}
    zero = EarningsTestResult(
        withheld=ZERO,
        trace=TraceEntry(
            step=f"earnings_test_{owner}",
            description=f"{owner}: earnings test does not apply (FRA {fra_year}-{fra_month:02d}"
            " reached or passed, or no benefit this year)",
            rules=used,
            lines={"withheld": ZERO},
        ),
    )
    if year > fra_year or months <= 0 or monthly <= 0:
        return zero
    if year < fra_year:
        counted, limit, per, covered = wages, exempt.under_nra_annual, 2, months
        label = "under FRA: $1 withheld per $2 over the annual exempt amount"
    else:
        before = fra_month - 1  # whole months of the year before the FRA month
        counted = cents(wages * Decimal(before) / 12)
        limit, per = exempt.year_reaching_nra_annual, 3
        covered = max(min(before, 12) - (12 - months), 0)
        label = (
            "year FRA is reached: $1 withheld per $3 over the higher amount, wages prorated to "
            f"the {before} months before the FRA month"
        )
    excess = max(counted - limit, ZERO)
    cap = monthly * covered
    withheld = min(cents(excess / per), cap)
    return EarningsTestResult(
        withheld=withheld,
        trace=TraceEntry(
            step=f"earnings_test_{owner}",
            description=f"{owner}: earnings test, {label}; withheld benefits are lost (the FRA "
            "recalculation that credits them is not modelled)",
            rules=used,
            lines={
                "counted_wages": counted,
                "exempt_amount": limit,
                "excess": excess,
                "benefit_in_test_months": cap,
                "withheld": withheld,
            },
        ),
    )


def _survivor_fra_index(birth_date: date, rules: TaxRules) -> int:
    table = rules.social_security.survivor.full_retirement_age.value
    assert table is not None
    fra = next(f for f in table if f.covers(birth_date))
    return _index(_attained(birth_date, fra.years, fra.months))


def survivor_benefit_for_year(
    owner: str,
    year: int,
    start_year: int,
    inflation: Decimal,
    *,
    birth_date: date,
    death_year: int,
    deceased_birth_date: date,
    deceased_pia_monthly: Decimal | None,
    deceased_claim_years: int,
    deceased_claim_months: int,
    deceased_current_monthly_benefit: Decimal | None,
    own_monthly: Decimal,
    own_months: int,
    rules: TaxRules,
    index: Decimal | None = None,
) -> BenefitYear:
    """Widow(er)'s benefit for `year` on the record of a spouse who died at the end of
    `death_year`, and what the survivor receives in all: each month the larger of their own
    benefit and the widow(er)'s benefit (the own benefit plus the excess).

    20 CFR 404.338: the deceased's PIA (a) raised by delayed credits the deceased earned (b); if
    the deceased claimed early, at most the larger of their reduced benefit and 82 1/2% of the PIA
    (c). 404.335(c): from age 60. 404.410(c)(1): reduced by months before the survivor's
    widow(er) FRA (404.409(b)) x .285 / months from 60 to that FRA. Entitlement is taken from
    January after the death (or the month the survivor reaches 60). With only the benefit the
    deceased was receiving known, it stands in for the PIA. Not modelled: the special PIA for a
    death before 62, the family maximum, disabled widow(er)s from 50, and switching strategies."""
    check_runnable(rules, [Feature.SS_SURVIVOR])
    sv = rules.social_security.survivor
    earliest = sv.earliest_age.value
    share = sv.benefit_share_of_pia.value
    floor = sv.reduced_floor_share_of_pia.value
    max_red = sv.max_reduction.value
    assert earliest is not None and share is not None and floor is not None
    assert max_red is not None
    if index is None:
        index = (Decimal(1) + inflation) ** (year - start_year)
    used = {
        "social_security.survivor.benefit_share_of_pia": show(share),
        "social_security.survivor.reduced_floor_share_of_pia": show(floor),
        "social_security.survivor.max_reduction": show(max_red),
    }
    # The deceased's benefit factor at death: claimed (reduced or with credits), or not claimed.
    if deceased_current_monthly_benefit is not None:
        pia = deceased_current_monthly_benefit
        factor = Decimal(1)
        basis = "the benefit the deceased was receiving (no PIA entered)"
    else:
        assert deceased_pia_monthly is not None
        pia = deceased_pia_monthly
        adj = claim_adjustment(
            deceased_birth_date, deceased_claim_years, deceased_claim_months, rules
        )
        if adj.entitlement_month <= (death_year, 12):
            factor = adj.factor
            basis = f"the deceased claimed at {deceased_claim_years}y{deceased_claim_months}m"
        else:
            age_years = death_year - deceased_birth_date.year
            if (age_years, 0) > adj.full_retirement_age:
                at_death = claim_adjustment(deceased_birth_date, min(age_years, 70), 0, rules)
                factor = max(at_death.factor, Decimal(1))
            else:
                factor = Decimal(1)
            basis = "the deceased had not claimed (delayed credits earned to death count)"
    unreduced = pia * share * max(factor, Decimal(1))
    at_earliest = _index(_attained(birth_date, earliest, 0))
    first = max(_index(date(death_year + 1, 1, 1)), at_earliest)
    fra = _survivor_fra_index(birth_date, rules)
    reduction = Decimal(0)
    if first < fra:
        reduction = Decimal(fra - first) * max_red / (fra - at_earliest)
    monthly_start = unreduced * (1 - reduction)
    if factor < 1:  # 404.338(c)
        monthly_start = min(monthly_start, max(pia * factor, pia * floor))
    ent_year, ent_month = _month(first)
    months = 0 if year < ent_year else (12 if year > ent_year else 13 - ent_month)
    monthly = cents(monthly_start * index) if months else ZERO
    # Each month: the larger of the own benefit and the widow(er)'s benefit.
    total = ZERO
    for m in range(1, 13):
        own = own_monthly if m > 12 - own_months else ZERO
        surv = monthly if m > 12 - months else ZERO
        total += max(own, surv)
    return BenefitYear(
        owner=owner,
        annual=total,
        monthly=max(monthly, own_monthly),
        months=max(months, own_months),
        trace=TraceEntry(
            step=f"social_security_survivor_{owner}",
            description=f"{owner}: survivor benefit on the deceased spouse's record ({basis}); "
            "PIA x index x (delayed credits) x (1 - early reduction), capped by 404.338(c) "
            "if the deceased claimed early; each month the larger of own and survivor benefit",
            rules=used,
            lines={
                "deceased_pia_start_year": pia,
                "deceased_factor": factor,
                "reduction": reduction,
                "survivor_monthly": monthly,
                "survivor_months": Decimal(months),
                "own_monthly": own_monthly,
                "own_months": Decimal(own_months),
                "annual": total,
            },
        ),
    )
