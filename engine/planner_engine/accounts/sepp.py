"""72(t) substantially equal periodic payments (IRC 72(t)(2)(A)(iv), Notice 2022-6).

Methods (Notice 2022-6 sec. 3.01):
- required minimum distribution: prior December 31 balance / the chosen table's entry for the age
  on the birthday in each year (recomputed yearly).
- fixed amortization: the level payment amortizing the starting balance over the table entry
  for the age in the first distribution year at the chosen rate. Payments are taken as an
  ordinary annuity (end of each year): P = B r / (1 - (1 + r)^-n), fractional n allowed. The
  notice does not fix the timing; this is a judgment call shown in the trace.
- fixed annuitization: B / annuity factor, the factor being the present value of $1 a year for
  life starting at the owner's age (annuity due) using the Treas. Reg. 1.401(a)(9)-9(e)
  mortality rates; blocked while those rates are null in the rules.

Rules applied: the rate may not exceed the greater of 5% and 120% of the federal mid-term rate
for either of the two months before the first payment (the caller enters that rate); tables are
the Uniform Lifetime (Appendix A) or Single Life table (Joint and Last Survivor not modelled);
one switch from a fixed method to the RMD method is allowed (sec. 3.03(b)); running out of money
is not a modification (sec. 3.03(a)). The series must continue until the later of 5 years from
the first payment and age 59½. Any other change before then (a different amount, an addition
other than investment experience, a transfer or rollover) is a modification: the 10% tax that
the exception avoided on all earlier payments is recaptured in that year (deferral-period
interest is not modelled), and that year's distributions lose the exception.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.ages import add_years_months, age_on_birthday_in, date_reaching
from planner_engine.accounts.money import ZERO, Cents, cents
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import Frozen, TraceEntry, need, show


class SeppMethod(StrEnum):
    RMD = "rmd"
    FIXED_AMORTIZATION = "fixed_amortization"
    FIXED_ANNUITIZATION = "fixed_annuitization"


class SeppPlan(Frozen):
    """A 72(t) series on one IRA or plan account, plus its running state."""

    account_id: str
    method: SeppMethod
    first_payment_date: date
    table: Literal["uniform_lifetime", "single_life"] = "uniform_lifetime"
    # Fixed methods: the starting balance (any date from the prior Dec 31 to the first payment),
    # the chosen rate and the federal mid-term rate it is checked against.
    starting_balance: Cents | None = None
    interest_rate: Decimal | None = Field(default=None, ge=0, le=1)
    federal_midterm_rate: Decimal | None = Field(default=None, ge=0, le=1)
    # State carried year to year.
    switched_to_rmd_year: int | None = None
    payments_excepted: Cents = Decimal("0.00")  # taxable amounts the SEPP exception covered
    modified_year: int | None = None
    exhausted: bool = False

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.method is not SeppMethod.RMD and (
            self.starting_balance is None
            or self.interest_rate is None
            or self.federal_midterm_rate is None
        ):
            raise ValueError(
                "fixed methods need starting_balance, interest_rate, federal_midterm_rate"
            )
        return self

    @property
    def active(self) -> bool:
        return self.modified_year is None and not self.exhausted

    def method_in(self, year: int) -> SeppMethod:
        if self.switched_to_rmd_year is not None and year >= self.switched_to_rmd_year:
            return SeppMethod.RMD
        return self.method


class SeppPayment(Frozen):
    account_id: str
    year: int
    method: SeppMethod
    scheduled: Cents
    lock_in_ends: date
    required: bool  # still inside the lock-in period
    trace: TraceEntry


def lock_in_ends(plan: SeppPlan, birth_date: date, rules: TaxRules) -> date:
    years = need(
        rules.distributions.sepp.minimum_years,
        "distributions.sepp.minimum_years",
        rules.tax_year,
        Feature.SEPP.value,
    )
    age = need(
        rules.distributions.early.penalty_free_age,
        "distributions.early.penalty_free_age",
        rules.tax_year,
        Feature.EARLY_DISTRIBUTIONS.value,
    )
    return max(add_years_months(plan.first_payment_date, years), date_reaching(birth_date, age))


def _life_expectancy(plan: SeppPlan, age: int, rules: TaxRules) -> tuple[str, Decimal]:
    sepp = rules.distributions.sepp
    path = f"distributions.sepp.{plan.table}_table"
    leaf = (
        sepp.uniform_lifetime_table if plan.table == "uniform_lifetime" else sepp.single_life_table
    )
    table = need(leaf, path, rules.tax_year, Feature.SEPP.value)
    top = max(table)
    if age >= top:
        return f"{path}[{top}]", table[top]
    if age not in table:
        raise ValueError(f"{path} has no entry for age {age}")
    return f"{path}[{age}]", table[age]


def max_interest_rate(plan: SeppPlan, rules: TaxRules) -> Decimal:
    sepp = rules.distributions.sepp
    floor = need(
        sepp.interest_rate_floor,
        "distributions.sepp.interest_rate_floor",
        rules.tax_year,
        Feature.SEPP.value,
    )
    mult = need(
        sepp.federal_midterm_multiplier,
        "distributions.sepp.federal_midterm_multiplier",
        rules.tax_year,
        Feature.SEPP.value,
    )
    assert plan.federal_midterm_rate is not None
    return max(floor, mult * plan.federal_midterm_rate)


def fixed_amortization_payment(balance: Decimal, rate: Decimal, years: Decimal) -> Decimal:
    if rate == 0:
        return cents(balance / years)
    return cents(balance * rate / (1 - (1 + rate) ** -years))


def annuity_factor(age: int, rate: Decimal, mortality: dict[int, Decimal]) -> Decimal:
    """Present value of $1 a year for life starting now (annuity due) at `rate`."""
    v = 1 / (1 + rate)
    factor = Decimal(0)
    survival = Decimal(1)
    top = max(mortality)
    for t, x in enumerate(range(age, top + 1)):
        factor += survival * v**t
        survival *= 1 - mortality[x]
        if survival <= 0:
            break
    return factor


def sepp_payment(
    plan: SeppPlan, year: int, prior_balance: Decimal, birth_date: date, rules: TaxRules
) -> SeppPayment:
    """The scheduled payment for `year` (prior_balance: the account at the prior Dec 31)."""
    check_runnable(rules, [Feature.SEPP, Feature.EARLY_DISTRIBUTIONS])
    if year < plan.first_payment_date.year:
        raise ValueError("the series has not started")
    method = plan.method_in(year)
    first_year = plan.first_payment_date.year
    ends = lock_in_ends(plan, birth_date, rules)
    used: dict[str, str] = {}
    lines: dict[str, Decimal] = {}
    if method is SeppMethod.RMD:
        age = age_on_birthday_in(birth_date, year)
        path, n = _life_expectancy(plan, age, rules)
        used[path] = show(n)
        amount = cents(prior_balance / n)
        lines.update({"prior_balance": prior_balance, "life_expectancy": n})
        how = "RMD method: prior Dec 31 balance / life expectancy (recomputed each year)"
    else:
        assert plan.starting_balance is not None and plan.interest_rate is not None
        cap = max_interest_rate(plan, rules)
        if plan.interest_rate > cap:
            raise ValueError(
                f"SEPP rate {plan.interest_rate} is above the {cap} allowed "
                "(greater of 5% or 120% of the federal mid-term rate)"
            )
        used["distributions.sepp.interest_rate_floor/multiplier"] = show(cap)
        age = age_on_birthday_in(birth_date, first_year)
        r = plan.interest_rate
        lines.update(
            {"starting_balance": plan.starting_balance, "interest_rate": r, "max_rate": cap}
        )
        if method is SeppMethod.FIXED_AMORTIZATION:
            path, n = _life_expectancy(plan, age, rules)
            used[path] = show(n)
            amount = fixed_amortization_payment(plan.starting_balance, r, n)
            lines["life_expectancy"] = n
            how = "fixed amortization: B r / (1 - (1 + r)^-n), end-of-year payments, fixed"
        else:
            mortality = need(
                rules.distributions.sepp.mortality_rates,
                "distributions.sepp.mortality_rates",
                rules.tax_year,
                "sepp fixed annuitization",
            )
            factor = annuity_factor(age, r, mortality)
            amount = cents(plan.starting_balance / factor)
            lines["annuity_factor"] = factor
            how = "fixed annuitization: B / annuity factor (1.401(a)(9)-9(e) mortality)"
    lines["scheduled"] = amount
    trace = TraceEntry(
        step=f"sepp_{plan.account_id}",
        description=f"72(t) SEPP, {how}; series locked until {ends.isoformat()} "
        "(later of 5 years from the first payment and 59½)",
        rules=used,
        lines=lines,
    )
    return SeppPayment(
        account_id=plan.account_id,
        year=year,
        method=method,
        scheduled=amount,
        lock_in_ends=ends,
        required=date(year, 1, 1) <= ends,
        trace=trace,
    )


class SeppYearOutcome(Frozen):
    plan: SeppPlan  # state after the year
    modified: bool
    recapture_base: Cents  # earlier payments whose 10% tax is recaptured
    recapture_tax: Cents
    trace: TraceEntry


def settle_sepp_year(
    plan: SeppPlan,
    payment: SeppPayment,
    *,
    distributed: Decimal,
    excepted_by_sepp: Decimal,
    additions: Decimal,
    exhausted: bool,
    rules: TaxRules,
) -> SeppYearOutcome:
    """Compare the year's actual activity on the SEPP account with the schedule.

    `distributed` is everything paid from the account in the year, `excepted_by_sepp` the part
    that escaped the 10% tax only because of the SEPP exception (not 59½), and `additions`
    contributions or rollovers in (anything but investment return).
    """
    modified = (
        payment.required
        and plan.active
        and not exhausted
        and (distributed != payment.scheduled or additions > 0)
    )
    rate = need(
        rules.distributions.early.additional_tax_rate,
        "distributions.early.additional_tax_rate",
        rules.tax_year,
        Feature.EARLY_DISTRIBUTIONS.value,
    )
    if modified:
        base = plan.payments_excepted
        tax = cents(base * rate)
        state = plan.model_copy(update={"modified_year": payment.year})
        what = (
            f"modified in {payment.year} before {payment.lock_in_ends}: distributed {distributed} "
            f"vs scheduled {payment.scheduled}, additions {additions}; recapture 10% of the "
            f"{base} excepted earlier (IRC 72(t)(4)); deferral interest not modelled"
        )
    else:
        base = tax = ZERO
        excepted = plan.payments_excepted + (excepted_by_sepp if payment.required else ZERO)
        state = plan.model_copy(update={"payments_excepted": excepted, "exhausted": exhausted})
        what = "series kept" + ("; account exhausted (not a modification)" if exhausted else "")
    trace = TraceEntry(
        step=f"sepp_settle_{plan.account_id}",
        description=f"72(t) SEPP: {what}",
        rules={"distributions.early.additional_tax_rate": show(rate)},
        lines={
            "scheduled": payment.scheduled,
            "distributed": distributed,
            "additions": additions,
            "recapture_base": base,
            "recapture_tax": tax,
        },
    )
    return SeppYearOutcome(
        plan=state, modified=modified, recapture_base=base, recapture_tax=tax, trace=trace
    )
