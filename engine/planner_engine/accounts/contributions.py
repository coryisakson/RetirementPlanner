"""Contributions with rules-table limits (Notice 2025-67, Rev. Proc. 2025-19).

Limits applied, per person and year (ages at December 31):
- elective deferrals to 401(k)/403(b) plans together, and to 457(b) plans separately: 402(g) plus
  the age-50 catch-up (ages 60-63: the larger 414(v)(2)(E) catch-up); capped at wages. If the
  prior year's FICA wages from the employer were above the 414(v)(7) threshold, the catch-up part
  is designated Roth. The 457(b) final-three-years catch-up is not modelled.
- 415(c) per plan: deferrals other than catch-up + employer + after-tax money; the after-tax part
  is cut first, then the employer part.
- IRAs: traditional + Roth together, the 219(b) limit plus the age-50 catch-up, capped at
  compensation (a joint return pools both spouses' wages; wages excluded on Form 2555 are not
  compensation, Pub. 590-A). Roth IRA income limits and traditional
  IRA deduction limits are not modelled: a traditional IRA contribution must be marked
  deductible, since nondeductible IRA basis (Form 8606) is not tracked.
- HSA: self-only or family limit plus the age-55 catch-up, per account (the family limit shared
  between spouses is not split).
An amount over a limit is not contributed; the excess is reported in the record and the trace.

Tax effects: pre-tax deferrals come off W-2 wages; designated Roth and after-tax deferrals do not.
Roth employer contributions are income in the year (1099-R, lines 4b/5b). HSA and deductible IRA
contributions are Schedule 1 adjustments. Employer money is not household cash.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Literal

from planner_engine.accounts.models import (
    Account,
    CashAccount,
    EmployerPlan,
    Hsa,
    OwnerId,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.accounts.money import ZERO, Cents, cents
from planner_engine.rules.models import FilingStatus, Leaf, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import Frozen, TraceEntry, need, show


class ContributionInput(Frozen):
    account_id: str
    employee_deferral: Cents = ZERO  # plan elective deferral, split by the plan's Roth %
    employer: Cents = ZERO  # plan match / nonelective
    after_tax: Cents = ZERO  # plan after-tax (needs the plan feature)
    amount: Cents = ZERO  # IRA, HSA, brokerage or cash deposit
    hsa_coverage: Literal["self_only", "family"] = "self_only"
    medicare_enrolled: bool = False  # the owner has Medicare this year: no HSA contributions
    deductible: bool = True  # traditional IRA: the user asserts the deduction is allowed


class ContributionRecord(Frozen):
    account_id: str
    owner: OwnerId
    requested: Cents
    accepted: Cents
    excess: Cents
    pre_tax: Cents = ZERO
    roth: Cents = ZERO
    after_tax: Cents = ZERO
    employer_pre_tax: Cents = ZERO
    employer_roth: Cents = ZERO
    wage_exclusion: Cents = ZERO  # off W-2 box 1
    adjustment: Cents = ZERO  # Schedule 1
    taxable_income: Cents = ZERO  # Roth employer contributions
    household_cash: Cents = ZERO  # paid from pay or savings
    trace: TraceEntry


@dataclass(frozen=True)
class Contributor:
    birth_date: date
    wages: Decimal
    prior_year_fica_wages: Decimal | None = None
    # Form 2555 exclusions (lines 36 + 42): not compensation for IRA and Roth IRA limits.
    excluded_compensation: Decimal = ZERO

    @property
    def ira_compensation(self) -> Decimal:
        return max(self.wages - self.excluded_compensation, ZERO)


def apply_contributions(
    accounts: Sequence[Account],
    contributions: Sequence[ContributionInput],
    year: int,
    people: Mapping[str, Contributor],
    filing_status: FilingStatus,
    rules: TaxRules,
) -> tuple[list[Account], list[ContributionRecord]]:
    """Apply contributions in the order given; returns updated accounts and one record each."""
    if not contributions:
        return list(accounts), []
    check_runnable(rules, [Feature.CONTRIBUTION_LIMITS])
    c = rules.contributions

    def value(name: str) -> Decimal:
        leaf: Leaf[Decimal] = getattr(c, name)
        return need(leaf, f"contributions.{name}", rules.tax_year, "contribution_limits")

    deferral_base = value("elective_deferral_402g")
    catch_50 = value("catch_up_50_plus")
    catch_60 = value("catch_up_60_to_63")
    roth_catch_threshold = value("roth_catch_up_wage_threshold")
    limit_415c = value("defined_contribution_415c")
    ira_base = value("ira")
    ira_catch = value("ira_catch_up_50_plus")
    hsa_self = value("hsa_self_only")
    hsa_family = value("hsa_family")
    hsa_catch = value("hsa_catch_up_55_plus")

    by_id = {a.id: a for a in accounts}
    order = [a.id for a in accounts]
    deferred: dict[tuple[str, str], Decimal] = {}  # (owner, "402g" | "457b") -> used
    ira_used: dict[str, Decimal] = {}
    records: list[ContributionRecord] = []
    joint = filing_status is FilingStatus.MFJ

    def age(owner: str) -> int:
        return year - people[owner].birth_date.year

    for item in contributions:
        account = by_id.get(item.account_id)
        if account is None:
            raise ValueError(f"contribution to unknown account {item.account_id!r}")
        owner = account.owner
        person = people[owner]
        a = age(owner)
        rules_used: dict[str, str] = {}
        notes: list[str] = []
        rec: dict[str, Decimal] = {}
        requested = item.employee_deferral + item.employer + item.after_tax + item.amount

        if isinstance(account, EmployerPlan):
            if item.amount:
                raise ValueError(f"{account.id}: use employee_deferral/employer/after_tax")
            if item.after_tax and not account.features.allows_after_tax:
                raise ValueError(f"{account.id}: plan does not allow after-tax contributions")
            group = "457b" if account.plan_type == "457b" else "402g"
            catch = catch_60 if 60 <= a <= 63 else (catch_50 if a >= 50 else ZERO)
            limit = deferral_base + catch
            used = deferred.get((owner, group), ZERO)
            used_wages = sum(v for (o, _), v in deferred.items() if o == owner)
            room = max(min(limit - used, person.wages - used_wages), ZERO)
            deferral = min(item.employee_deferral, room)
            regular = min(deferral, max(deferral_base - used, ZERO))
            catch_up = deferral - regular
            deferred[(owner, group)] = used + deferral
            rules_used["contributions.elective_deferral_402g"] = show(deferral_base)
            if catch:
                rules_used["contributions.catch_up"] = show(catch)
            roth = cents(regular * account.roth_percentage)
            roth_catch = (
                person.prior_year_fica_wages is not None
                and person.prior_year_fica_wages > roth_catch_threshold
            )
            if roth_catch and catch_up:
                notes.append("catch-up must be Roth: prior-year FICA wages over the threshold")
                rules_used["contributions.roth_catch_up_wage_threshold"] = show(
                    roth_catch_threshold
                )
                roth += catch_up
            else:
                roth += cents(catch_up * account.roth_percentage)
            pre = deferral - roth
            # 415(c): annual additions other than catch-up
            room_415 = max(limit_415c - regular, ZERO)
            employer = min(item.employer, room_415)
            after_tax = min(item.after_tax, room_415 - employer)
            if after_tax + employer < item.after_tax + item.employer:
                notes.append("415(c) annual additions limit reached")
            rules_used["contributions.defined_contribution_415c"] = show(limit_415c)
            emp_roth = employer if account.roth_employer_contributions else ZERO
            emp_pre = employer - emp_roth
            roth_year = account.roth_first_contribution_year
            if roth or emp_roth:
                roth_year = roth_year if roth_year is not None else year
            account = account.model_copy(
                update={
                    "pre_tax": account.pre_tax + pre + emp_pre,
                    "roth_contributions": account.roth_contributions + roth + emp_roth,
                    "roth_first_contribution_year": roth_year,
                    "after_tax_basis": account.after_tax_basis + after_tax,
                }
            )
            accepted = deferral + employer + after_tax
            rec = {
                "pre_tax": pre,
                "roth": roth,
                "after_tax": after_tax,
                "employer_pre_tax": emp_pre,
                "employer_roth": emp_roth,
                "wage_exclusion": pre,
                "taxable_income": emp_roth,
                "household_cash": deferral + after_tax,
            }
        elif isinstance(account, (TraditionalIra, RothIra)):
            if isinstance(account, TraditionalIra) and not item.deductible:
                raise ValueError(
                    f"{account.id}: nondeductible traditional IRA contributions (basis) are not "
                    "modelled"
                )
            limit = ira_base + (ira_catch if a >= 50 else ZERO)
            used = ira_used.get(owner, ZERO)
            comp = person.ira_compensation
            if joint:
                other = "spouse" if owner == "taxpayer" else "taxpayer"
                if other in people:
                    comp += people[other].ira_compensation - ira_used.get(other, ZERO)
            if any(people[o].excluded_compensation for o in people if joint or o == owner):
                notes.append(
                    "compensation excludes Form 2555 excluded income (Pub. 590-A, What Isn't "
                    "Compensation?)"
                )
            room = max(min(limit - used, comp - used), ZERO)
            accepted = min(item.amount, room)
            ira_used[owner] = used + accepted
            rules_used["contributions.ira"] = show(ira_base)
            if a >= 50:
                rules_used["contributions.ira_catch_up_50_plus"] = show(ira_catch)
            if isinstance(account, TraditionalIra):
                account = account.model_copy(update={"balance": account.balance + accepted})
                rec = {"pre_tax": accepted, "adjustment": accepted}
                notes.append(
                    "deduction asserted by the user (active-participant phase-out not modelled)"
                )
            else:
                first = account.first_contribution_year
                account = account.model_copy(
                    update={
                        "contributions": account.contributions + accepted,
                        "first_contribution_year": first if first is not None else year,
                    }
                )
                rec = {"roth": accepted}
                notes.append("Roth IRA income limit not modelled")
            rec["household_cash"] = accepted
        elif isinstance(account, Hsa):
            base = hsa_family if item.hsa_coverage == "family" else hsa_self
            limit = base + (hsa_catch if a >= 55 else ZERO)
            accepted = min(item.amount, limit)
            rules_used[f"contributions.hsa_{item.hsa_coverage}"] = show(base)
            if a >= 55:
                rules_used["contributions.hsa_catch_up_55_plus"] = show(hsa_catch)
            if item.medicare_enrolled:
                # Enrollment (even Part A alone) ends eligibility; the first-year proration by
                # month is not modelled, so the whole Medicare year is stopped.
                accepted = ZERO
                notes.append(
                    f"{year}: contributions stopped, the owner is enrolled in Medicare "
                    "(enrollment in Medicare ends HSA contribution eligibility, "
                    "IRC 223(b)(7); Pub. 969)"
                )
            account = account.model_copy(update={"balance": account.balance + accepted})
            rec = {"adjustment": accepted, "household_cash": accepted}
        elif isinstance(account, TaxableAccount):
            accepted = item.amount
            account = account.model_copy(
                update={
                    "balance": account.balance + accepted,
                    "cost_basis": account.cost_basis + accepted,
                }
            )
            rec = {"household_cash": accepted}
        else:
            assert isinstance(account, CashAccount)
            accepted = item.amount
            account = account.model_copy(update={"balance": account.balance + accepted})
            rec = {"household_cash": accepted}

        excess = requested - accepted
        if excess:
            notes.append(f"{excess} over the limit not contributed")
        by_id[account.id] = account
        records.append(
            ContributionRecord(
                account_id=account.id,
                owner=owner,
                requested=requested,
                accepted=accepted,
                excess=excess,
                trace=TraceEntry(
                    step=f"contribution_{account.id}",
                    description=f"Contribution to {account.kind} {account.id} (age {a} at Dec 31)"
                    + (": " + "; ".join(notes) if notes else ""),
                    rules=rules_used,
                    lines={"requested": requested, "accepted": accepted, "excess": excess, **rec},
                ),
                **rec,
            )
        )
    return [by_id[i] for i in order], records
