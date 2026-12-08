"""How a non-spouse heir draws an inherited account, and the heir's income tax on it.

Payout rules (Treas. Reg. 1.401(a)(9)-3, -4, -5, T.D. 10001; Pub. 590-B ch. 1):
- Designated beneficiary who is not an eligible designated beneficiary (EDB): the 10-year rule,
  everything out by the end of the year of the 10th anniversary of the death (-3(c)(3)). When the
  owner died on or after the required beginning date (RBD), an annual RMD is also due in years
  1-9 (-5(d)(1)(i)): prior December 31 balance / the greater of the heir's and the owner's
  remaining life expectancy (-5(d)(1)(ii); Single Life Table, -5(d)(3)).
- EDB (-4(e)(1)): not more than 10 years younger, disabled or chronically ill: life-expectancy
  payments (-3(c)(4)); a minor child of the owner: life-expectancy payments until 21, then
  everything by the year of the 10th anniversary of the 21st birthday (-5(e)(4)).
- Roth IRA and designated Roth: as if the owner died before the RBD (1.408A-6 Q&A-14(b)), so
  no annual RMD under the 10-year rule; qualified distributions are tax-free.
- HSA to a non-spouse: its value is the heir's income in the year of death (IRC 223(f)(8)(B)).

Engine conventions (not rule values): death is at the end of the death year D; the heir draws on
January 1 of years D+1.., the rest grows at the account's own return; the RMD uses that start
balance. Heir tax = federal tax on (heir's indexed wages + taxable distribution) - federal tax on
the wages alone, with the heir's filing status and the year's (projected) rules; heir state tax
is not modelled. Taxes are also shown in death-year dollars, discounted at the account's return,
so value = present value of the distributions and value - discounted tax = net to the heir.

Policies within the rule: even (equal shares of what is left, at least the RMD), back-loaded
(only the RMDs, the rest in the last year), or tax-minimizing: every candidate (even,
back-loaded, and filling the heir's ordinary income to the top of each bracket each year, at
least the RMD, the rest in the last year) is run through the tax core and the lowest discounted
tax is kept.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from planner_engine.accounts.ages import add_years_months
from planner_engine.accounts.money import ZERO, cents, cents_up
from planner_engine.inheritance.models import Heir, HeirPolicy, PayoutRule, ScheduleYear
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import TraceEntry, show
from planner_engine.tax.federal import TaxResult, compute_federal_tax
from planner_engine.tax.inputs import Person, TaxInput

RulesFor = Callable[[int], TaxRules]
MAX_PAYOUT_YEARS = 100
BRACKET_RATES = ("0.10", "0.12", "0.22", "0.24", "0.32", "0.35")


_EXTRA_CACHE: dict[tuple[object, ...], tuple[TaxRules, tuple[Decimal, Decimal]]] = {}
_EXTRA_CACHE_MAX = 65536


class HeirTax:
    """The heir's federal tax with and without inherited distributions, cached per year."""

    def __init__(self, heir: Heir, rules_for: RulesFor, inflation: Decimal, start_year: int):
        self.heir = heir
        self.rules_for = rules_for
        self.inflation = inflation
        self.start_year = start_year
        self._base: dict[int, TaxResult] = {}

    def _input(self, year: int, distribution: Decimal) -> TaxInput:
        age = year - self.heir.birth_date.year
        person = Person(age=max(age, 0))
        status = self.heir.status
        wages = cents(self.heir.income * (1 + self.inflation) ** (year - self.start_year))
        return TaxInput(
            filing_status=status,
            taxpayer=person,
            spouse=person if status is FilingStatus.MFJ else None,
            wages=wages,
            retirement_distributions=distribution,
        )

    def base(self, year: int) -> TaxResult:
        if year not in self._base:
            self._base[year] = compute_federal_tax(self._input(year, ZERO), self.rules_for(year))
        return self._base[year]

    def extra(self, year: int, taxable: Decimal) -> tuple[Decimal, Decimal]:
        """(extra federal tax, marginal ordinary rate) from `taxable` more ordinary income."""
        base = self.base(year)
        if taxable <= 0:
            return ZERO, base.marginal_ordinary_rate
        rules = self.rules_for(year)
        # Pure in everything in the key (the rule set by identity, kept so its id is not reused),
        # and shared by every heir model in the process: the same heir meets the same amounts in
        # the same years across the many projections of one analysis.
        key = (
            self.heir,
            self.inflation,
            self.start_year,
            id(rules),
            year,
            taxable,
            taxable.as_tuple().exponent,
        )
        hit = _EXTRA_CACHE.get(key)
        if hit is not None and hit[0] is rules:
            return hit[1]
        with_it = compute_federal_tax(self._input(year, taxable), rules)
        out = (with_it.total_tax - base.total_tax, with_it.marginal_ordinary_rate)
        if len(_EXTRA_CACHE) >= _EXTRA_CACHE_MAX:
            _EXTRA_CACHE.clear()
        _EXTRA_CACHE[key] = (rules, out)
        return out

    def room(self, year: int, rate: Decimal) -> Decimal | None:
        """Ordinary income that fits before the heir's taxable income passes the top of the
        `rate` bracket (unused deductions included); None if there is no such bracket."""
        rules = self.rules_for(year)
        table = rules.federal.ordinary_brackets.value
        assert table is not None
        brackets = table.get(self.heir.status)
        idx = next((i for i, b in enumerate(brackets) if b.rate == rate), None)
        if idx is None or idx + 1 >= len(brackets):
            return None
        top = brackets[idx + 1].over
        base = self.base(year)
        unused = max(base.deduction + base.senior_deduction.amount - base.agi, ZERO)
        return max(top - base.taxable_income, ZERO) + unused


@dataclass(frozen=True)
class PayoutPlan:
    rule: PayoutRule
    text: str
    first_year: int
    last_year: int | None  # everything out by the end of it (None: life expectancy only)
    heir_divisor: Decimal | None  # initial heir life expectancy (year 1)
    owner_divisor: Decimal | None  # owner's remaining life expectancy in year 1
    annual_rmd_until: int | None  # last year with an annual RMD


def _slt(rules: TaxRules, age: int) -> Decimal:
    table = rules.distributions.sepp.single_life_table.value
    assert table is not None
    top = max(table)
    return table[min(max(age, 0), top)]


def payout_plan(
    heir: Heir,
    kind: str,
    death_year: int,
    owner_birth: date,
    owner_after_rbd: bool,
    rules: TaxRules,
) -> PayoutPlan:
    """The payout rule for `heir` inheriting a `kind` account ("pretax" or "roth")."""
    check_runnable(rules, [Feature.INHERITED_RMD])
    b = rules.rmd.beneficiaries
    ten = b.ten_year_rule_years.value
    gap = b.eligible_max_years_younger.value
    majority = b.age_of_majority.value
    assert ten is not None and gap is not None and majority is not None
    first = death_year + 1
    heir_le = _slt(rules, first - heir.birth_date.year)
    owner_le = _slt(rules, death_year - owner_birth.year) - 1 if owner_after_rbd else None
    roth = kind == "roth"
    if heir.disabled_or_chronically_ill or heir.birth_date <= add_years_months(owner_birth, gap):
        why = (
            "disabled or chronically ill"
            if heir.disabled_or_chronically_ill
            else f"not more than {gap} years younger than the owner"
        )
        return PayoutPlan(
            "life_expectancy",
            f"Eligible designated beneficiary ({why}): yearly payments over the life expectancy "
            "(Single Life Table at the heir's age in the year after death, less 1 a year"
            + (", or the owner's remaining life expectancy if longer" if owner_le else "")
            + ")",
            first,
            None,
            heir_le,
            owner_le,
            None,
        )
    majority_date = add_years_months(heir.birth_date, majority)
    if heir.relationship == "child" and majority_date > date(death_year, 12, 31):
        last = majority_date.year + ten
        return PayoutPlan(
            "minor_then_ten_year",
            f"Minor child: life-expectancy payments until age {majority} "
            f"({majority_date.year}), then the {ten}-year rule: empty by the end of {last} "
            "(the yearly payments continue until then)",
            first,
            last,
            heir_le,
            owner_le,
            last - 1,
        )
    last = death_year + ten
    if owner_after_rbd and not roth:
        return PayoutPlan(
            "ten_year_annual_rmd",
            f"{ten}-year rule: empty by the end of {last}; the owner died on or after the "
            f"required beginning date, so an RMD is due each year {first}-{last - 1}",
            first,
            last,
            heir_le,
            owner_le,
            last - 1,
        )
    return PayoutPlan(
        "ten_year",
        f"{ten}-year rule: empty by the end of {last}; no yearly RMD"
        + (" (Roth: treated as dying before the required beginning date)" if roth else ""),
        first,
        last,
        heir_le,
        owner_le,
        None,
    )


def _divisor(plan: PayoutPlan, t: int) -> Decimal | None:
    """Year t (1 = the year after death) applicable denominator, or None if no RMD is due."""
    year = plan.first_year + t - 1
    if plan.rule == "ten_year":
        return None
    if plan.annual_rmd_until is not None and year > plan.annual_rmd_until:
        return None
    heir = plan.heir_divisor - (t - 1) if plan.heir_divisor is not None else None
    owner = plan.owner_divisor - (t - 1) if plan.owner_divisor is not None else None
    options = [d for d in (heir, owner) if d is not None]
    return max(options) if options else None


@dataclass
class _Run:
    label: str
    years: list[ScheduleYear]
    tax: Decimal  # discounted
    tax_nominal: Decimal


def _simulate(
    label: str,
    plan: PayoutPlan,
    value: Decimal,
    taxable_share: Decimal,
    growth: Decimal,
    heir_tax: HeirTax | None,
    choose: Callable[[int, int, Decimal, Decimal], Decimal],
) -> _Run:
    """Run one withdrawal choice; `choose(t, year, balance, required)` -> the amount wanted."""
    balance = value
    years: list[ScheduleYear] = []
    tax_pv = tax_nominal = ZERO
    t = 1
    while balance > 0 and t <= MAX_PAYOUT_YEARS:
        year = plan.first_year + t - 1
        div = _divisor(plan, t)
        last = (plan.last_year is not None and year >= plan.last_year) or (
            div is not None and div <= 1
        )
        required = (
            balance
            if last
            else (min(cents_up(balance / div), balance) if div is not None else ZERO)
        )
        amount = (
            balance
            if last
            else min(balance, max(required, cents(choose(t, year, balance, required))))
        )
        taxable = cents(amount * taxable_share)
        if heir_tax is not None:
            tax, marginal = heir_tax.extra(year, taxable)
        else:
            tax, marginal = ZERO, ZERO
        factor = (1 + growth) ** (t - 1)
        tax_pv += tax / factor
        tax_nominal += tax
        years.append(
            ScheduleYear(
                year=year,
                heir_age=year - (heir_tax.heir.birth_date.year if heir_tax else 0),
                start_balance=balance,
                required=required,
                distribution=amount,
                taxable=taxable,
                heir_tax=tax,
                after_tax=amount - tax,
                marginal_rate=marginal,
                divisor=div,
            )
        )
        balance = cents((balance - amount) * (1 + growth))
        t += 1
    return _Run(label, years, cents(tax_pv), tax_nominal)


def inherited_schedule(
    *,
    plan: PayoutPlan,
    value: Decimal,
    taxable_share: Decimal,
    growth: Decimal,
    heir_tax: HeirTax | None,
    policy: HeirPolicy,
) -> tuple[_Run, dict[str, Decimal]]:
    """The schedule kept under `policy` and every candidate's discounted tax."""

    def remaining_years(year: int) -> int | None:
        return plan.last_year - year + 1 if plan.last_year is not None else None

    def even(t: int, year: int, balance: Decimal, required: Decimal) -> Decimal:
        n = remaining_years(year)
        return balance / n if n else required

    def back(t: int, year: int, balance: Decimal, required: Decimal) -> Decimal:
        return required

    if heir_tax is None or taxable_share <= 0:  # tax-free (Roth): let it grow to the end
        run = _simulate("back-loaded (tax-free)", plan, value, taxable_share, growth, None, back)
        return run, {run.label: ZERO}
    runs: list[_Run] = []
    if policy in ("even", "tax_minimizing"):
        runs.append(_simulate("even", plan, value, taxable_share, growth, heir_tax, even))
    if policy in ("back_loaded", "tax_minimizing"):
        runs.append(_simulate("back-loaded", plan, value, taxable_share, growth, heir_tax, back))
    if policy == "tax_minimizing":
        for r in BRACKET_RATES:
            rate = Decimal(r)

            def fill(
                t: int, year: int, balance: Decimal, required: Decimal, rate: Decimal = rate
            ) -> Decimal:
                room = heir_tax.room(year, rate)
                return room / taxable_share if room is not None else required

            runs.append(
                _simulate(
                    f"fill to the top of the {rate * 100:.0f}% bracket",
                    plan,
                    value,
                    taxable_share,
                    growth,
                    heir_tax,
                    fill,
                )
            )
    best = min(runs, key=lambda x: x.tax)  # ties: the first (even, then back-loaded)
    return best, {x.label: x.tax for x in runs}


def heir_income_now(heir_tax: HeirTax, year: int, taxable: Decimal) -> tuple[Decimal, Decimal]:
    """Tax on income the heir must include at once (an HSA, IRC 223(f)(8)(B))."""
    return heir_tax.extra(year, taxable)


def schedule_trace(
    account_id: str, heir: Heir, rule_text: str, run: _Run, growth: Decimal
) -> TraceEntry:
    return TraceEntry(
        step=f"inherited_{account_id}_{heir.id}",
        description=f"{heir.label}: {rule_text}. Schedule '{run.label}'. Heir tax = federal tax "
        "on (heir wages + taxable distribution) - on the wages alone; discounted to the death "
        "year at the account's return",
        rules={"growth_and_discount_rate": show(growth)},
        lines={
            "distributions": sum((y.distribution for y in run.years), ZERO),
            "heir_tax_nominal": run.tax_nominal,
            "heir_tax_discounted": run.tax,
            "years": Decimal(len(run.years)),
        },
    )


__all__ = [
    "HeirTax",
    "PayoutPlan",
    "heir_income_now",
    "inherited_schedule",
    "payout_plan",
    "schedule_trace",
]
