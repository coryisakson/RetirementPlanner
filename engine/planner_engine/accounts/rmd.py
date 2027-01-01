"""Required minimum distributions for account owners (Pub. 590-B ch. 1, Treas. Reg. 1.401(a)(9)).

- Start: the year the owner reaches the applicable age for their birth date (rules table; the
  null 1959 cohort raises `RulesBlockedError` for owners born in 1959 only).
- Amount: the prior December 31 balance divided by the Uniform Lifetime Table entry for the age
  on the birthday in the year, rounded up to the cent. The Joint and Last Survivor table (spouse
  sole beneficiary more than 10 years younger) is not modelled: the Uniform table gives a larger
  RMD, and the trace says so.
- Accounts: traditional IRAs and the pre-tax and after-tax parts of 401(k)/403(b)/457(b) plans.
  Roth IRAs and designated Roth accounts have no lifetime RMDs.
- Still-working exception: no RMD from the current employer's plan before the year the owner
  separates from that employer (plan checkbox; not for 5% owners or IRAs). The separation year
  itself is a distribution year.
- Aggregation: an owner's IRA RMDs are added together and may come from any of their IRAs; each
  employer plan's RMD comes from that plan (403(b) aggregation is not used, which is always
  compliant).
- The first-year option to delay to April 1 of the next year is not modelled: each year's RMD is
  taken in that year.
- A surviving spouse's inherited IRA or plan (`inherited_from`, step 11): RMDs from the year the
  deceased would have reached the applicable age, over the survivor's Single Life Table entry.
  Non-spouse heirs are in `planner_engine.inheritance.schedule`.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from decimal import Decimal

from planner_engine.accounts.ages import age_on_birthday_in, year_reaching
from planner_engine.accounts.models import Account, EmployerPlan, OwnerId, TraditionalIra
from planner_engine.accounts.money import ZERO, Cents, cents_up
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import Feature, rmd_applicable_age
from planner_engine.tax.common import Frozen, TraceEntry, need, show


class RmdRequirement(Frozen):
    account_id: str
    owner: OwnerId
    group: str  # "ira:<owner>" (aggregated) or "plan:<account id>"
    applicable_age: Decimal
    first_year: int
    age: int  # on the birthday in the year
    divisor: Decimal
    prior_balance: Cents
    amount: Cents
    trace: TraceEntry


class RmdGroup(Frozen):
    group: str
    owner: OwnerId
    account_ids: tuple[str, ...]
    required: Cents


def uniform_divisor(rules: TaxRules, age: int) -> Decimal:
    """Uniform Lifetime Table divisor for the age on the birthday in the year."""
    table = need(
        rules.rmd.uniform_lifetime_table,
        "rmd.uniform_lifetime_table",
        rules.tax_year,
        Feature.RMD.value,
    )
    top = max(table)
    if age >= top:
        return table[top]
    if age not in table:
        raise ValueError(f"no Uniform Lifetime Table entry for age {age}")
    return table[age]


def _requirement(
    account: TraditionalIra | EmployerPlan,
    group: str,
    applicable: Decimal,
    first_year: int,
    age: int,
    divisor: Decimal,
    prior: Decimal,
    amount: Decimal,
    trace: TraceEntry,
) -> RmdRequirement:
    return RmdRequirement(
        account_id=account.id,
        owner=account.owner,
        group=group,
        applicable_age=applicable,
        first_year=first_year,
        age=age,
        divisor=divisor,
        prior_balance=prior,
        amount=amount,
        trace=trace,
    )


def account_rmd(
    account: Account,
    year: int,
    birth_date: date,
    rules: TaxRules,
    *,
    spouse_birth_date: date | None = None,
) -> RmdRequirement | None:
    """The RMD for one account for `year`, from its balance at the prior December 31."""
    if isinstance(account, TraditionalIra):
        prior = account.balance
        group = f"ira:{account.owner}"
    elif isinstance(account, EmployerPlan):
        prior = max(account.rmd_base, ZERO)
        group = f"plan:{account.id}"
    else:
        return None
    if prior <= 0:
        return None
    inherited = account.inherited_from
    if inherited is not None:
        return _spouse_beneficiary_rmd(account, year, birth_date, rules, prior, group)
    applicable = rmd_applicable_age(rules, birth_date)  # blocks only the null (1959) cohort
    first_year = year_reaching(birth_date, applicable)
    notes = [f"applicable age {applicable} (born {birth_date}), first RMD year {first_year}"]
    if isinstance(account, EmployerPlan):
        working = account.separation_year is None or account.separation_year > year
        if working and account.still_working_rmd_exception and not account.five_percent_owner:
            if year >= first_year:
                notes.append("still-working exception: no RMD from this employer's plan")
            first_year = max(first_year, (account.separation_year or year + 1))
        elif account.separation_year is not None and account.five_percent_owner:
            notes.append("5% owner: no still-working exception")
    if year < first_year:
        return None
    age = age_on_birthday_in(birth_date, year)
    divisor = uniform_divisor(rules, age)
    amount = cents_up(prior / divisor)
    if spouse_birth_date is not None and spouse_birth_date.year - birth_date.year > 10:
        notes.append(
            "spouse more than 10 years younger: if the sole beneficiary, the Joint and Last "
            "Survivor table (not modelled) would give a smaller RMD"
        )
    trace = TraceEntry(
        step=f"rmd_{account.id}",
        description="RMD = prior Dec 31 balance / Uniform Lifetime Table (age on birthday); "
        + "; ".join(notes),
        rules={
            "rmd.applicable_age_by_birth_date": show(applicable),
            f"rmd.uniform_lifetime_table[{age}]": show(divisor),
        },
        lines={"prior_balance": prior, "divisor": divisor, "rmd": amount},
    )
    return _requirement(account, group, applicable, first_year, age, divisor, prior, amount, trace)


def _spouse_beneficiary_rmd(
    account: TraditionalIra | EmployerPlan,
    year: int,
    birth_date: date,
    rules: TaxRules,
    prior: Decimal,
    group: str,
) -> RmdRequirement | None:
    """Spouse beneficiary of an inherited IRA or plan (step 11): no RMD before the year the
    deceased would have reached the applicable age (1.401(a)(9)-3(d)), then prior balance / the
    survivor's Single Life Table entry for the age in the year (recalculated each year)."""
    inherited = account.inherited_from
    assert inherited is not None
    applicable = rmd_applicable_age(rules, inherited.birth_date)
    first_year = max(year_reaching(inherited.birth_date, applicable), inherited.death_year + 1)
    if year < first_year:
        return None
    table = need(
        rules.distributions.sepp.single_life_table,
        "distributions.sepp.single_life_table",
        rules.tax_year,
        Feature.INHERITED_RMD.value,
    )
    age = age_on_birthday_in(birth_date, year)
    divisor = table[min(age, max(table))]
    amount = cents_up(prior / divisor) if divisor > 1 else prior
    trace = TraceEntry(
        step=f"rmd_{account.id}",
        description="Inherited by the surviving spouse (not treated as own): RMDs from the year "
        f"the deceased would have reached {applicable} ({first_year}); prior Dec 31 balance / "
        "the survivor's Single Life Table entry for the age in the year",
        rules={
            "rmd.applicable_age_by_birth_date (deceased)": show(applicable),
            f"distributions.sepp.single_life_table[{age}]": show(divisor),
        },
        lines={"prior_balance": prior, "divisor": divisor, "rmd": amount},
    )
    return _requirement(account, group, applicable, first_year, age, divisor, prior, amount, trace)


def rmd_requirements(
    accounts: Sequence[Account], year: int, birth_dates: Mapping[str, date], rules: TaxRules
) -> list[RmdRequirement]:
    """Per-account RMDs for `year` from start-of-year (prior December 31) balances."""
    out: list[RmdRequirement] = []
    for account in accounts:
        other = "spouse" if account.owner == "taxpayer" else "taxpayer"
        req = account_rmd(
            account,
            year,
            birth_dates[account.owner],
            rules,
            spouse_birth_date=birth_dates.get(other),
        )
        if req is not None:
            out.append(req)
    return out


def rmd_groups(requirements: Sequence[RmdRequirement]) -> list[RmdGroup]:
    """Aggregate: IRAs per owner; each employer plan alone."""
    groups: dict[str, list[RmdRequirement]] = {}
    for r in requirements:
        groups.setdefault(r.group, []).append(r)
    return [
        RmdGroup(
            group=g,
            owner=reqs[0].owner,
            account_ids=tuple(r.account_id for r in reqs),
            required=sum((r.amount for r in reqs), ZERO),
        )
        for g, reqs in groups.items()
    ]
