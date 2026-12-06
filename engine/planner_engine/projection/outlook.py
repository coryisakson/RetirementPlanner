"""Explanations built from the projection: the income waterfall of each year, the RMD tax
threshold, and the year from which tax never goes away.

Income waterfall (Form 1040 order): RMD + taxable Social Security + Roth conversions + other
ordinary income + qualified dividends and gains = total income (line 9); less adjustments = AGI
(line 11); less the standard deduction (line 12) and the senior deduction (line 13b) = taxable
income (line 15). The standard plus senior deduction is the "tax-free zone": ordinary income up
to it is taxed at 0%.

RMD tax threshold: the RMD is the prior December 31 balance / the Uniform Lifetime Table divisor,
so the RMD alone fills the tax-free zone when the balance reaches zone x divisor. Above that
balance, the RMD by itself makes income taxable whatever else the household does.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from decimal import Decimal

from planner_engine.accounts.models import Account, EmployerPlan, TraditionalIra
from planner_engine.accounts.money import ZERO, cents
from planner_engine.accounts.rmd import uniform_divisor
from planner_engine.projection.models import (
    IncomeWaterfall,
    NearbyThreshold,
    RmdOutlook,
    RmdOutlookYear,
    TaxOutlook,
    YearRow,
)
from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.step import YearResult
from planner_engine.tax.common import show, whole_dollars

# Display names for cliff kinds whose upper-cased key is not the name ("ACA", "IRMAA" are).
_CLIFF_MEASURES = {"medicaid": "Medicaid", "aca_silver": "ACA Silver"}


def _d(x: Decimal) -> str:
    return f"${x:,.0f}"


def income_waterfall(res: YearResult, rules: TaxRules, status: FilingStatus) -> IncomeWaterfall:
    tax, ti = res.tax, res.tax_input
    rmd = whole_dollars(
        sum((w.ordinary_income for w in res.withdrawals if w.purpose == "rmd"), ZERO)
    )
    conv = whole_dollars(
        sum((w.ordinary_income for w in res.withdrawals if w.purpose == "conversion"), ZERO)
    )
    tss = tax.taxable_social_security
    pref = ti.qualified_dividends + tax.capital_gains.included
    other = tax.total_income - rmd - tss - conv - pref
    sd = tax.deduction
    senior = tax.senior_deduction.amount
    zone = sd + senior
    income_before = tax.agi
    zone_left = max(zone - income_before, ZERO)
    over_zone = max(rmd - zone, ZERO)

    thresholds: list[NearbyThreshold] = [
        NearbyThreshold(
            key="deduction",
            label="Tax-free zone: standard + senior deduction",
            measure="AGI",
            value=income_before,
            threshold=zone,
            distance=zone - income_before,
            rule="federal.standard_deduction, federal.senior_deduction",
        )
    ]
    brackets = rules.federal.ordinary_brackets.value
    if brackets is not None:
        table = brackets.get(status)
        for i, b in enumerate(table[:-1]):
            top = table[i + 1].over
            thresholds.append(
                NearbyThreshold(
                    key=f"bracket_{b.rate * 100:.0f}_top",
                    label=f"Top of the {b.rate * 100:.0f}% bracket",
                    measure="taxable income",
                    value=tax.taxable_income,
                    threshold=top,
                    distance=top - tax.taxable_income,
                    rule=f"federal.ordinary_brackets.{status.value}[{i + 1}].over",
                )
            )
            if top > tax.taxable_income:
                break
    gains = rules.federal.ltcg_qd_brackets.value
    if gains is not None:
        top = gains.get(status)[1].over
        thresholds.append(
            NearbyThreshold(
                key="ltcg_0_top",
                label="Top of the 0% gains bracket",
                measure="taxable income",
                value=tax.taxable_income,
                threshold=top,
                distance=top - tax.taxable_income,
                rule=f"federal.ltcg_qd_brackets.{status.value}[1].over",
            )
        )
    ss = tax.social_security
    if ss is not None:
        for key, label, amount in (
            ("ss_base", "Social Security starts to be taxed (base amount)", ss.base_amount),
            (
                "ss_adjusted_base",
                "Social Security taxed at up to 85% (adjusted base)",
                ss.adjusted_base_amount,
            ),
        ):
            thresholds.append(
                NearbyThreshold(
                    key=key,
                    label=label,
                    measure="provisional income",
                    value=ss.provisional_income,
                    threshold=amount,
                    distance=amount - ss.provisional_income,
                    rule="federal.ss_taxability",
                )
            )
    if res.cliffs is not None:
        for h in res.cliffs.headroom:
            if h.threshold is None:
                continue
            thresholds.append(
                NearbyThreshold(
                    key=h.cliff,
                    label=h.label,
                    measure=f"{_CLIFF_MEASURES.get(h.cliff, h.cliff.upper())} MAGI",
                    value=h.magi,
                    threshold=h.threshold,
                    distance=h.threshold - h.magi,
                    rule=f"cliffs.{h.cliff}",
                )
            )
    ahead = [t for t in thresholds if t.distance >= 0]
    nearest = min(ahead, key=lambda t: t.distance).key if ahead else None

    parts = [f"RMD {_d(rmd)}", f"taxable Social Security {_d(tss)}"]
    if conv:
        parts.append(f"Roth conversions {_d(conv)}")
    parts.append(f"other income {_d(other)}")
    if pref:
        parts.append(f"dividends and gains {_d(pref)}")
    text = (
        " + ".join(parts)
        + f" = total income {_d(tax.total_income)}"
        + (f"; less adjustments {_d(tax.adjustments)}" if tax.adjustments else "")
        + f"; less deduction {_d(sd)}"
        + (f" and senior deduction {_d(senior)}" if senior else "")
        + f" = taxable income {_d(tax.taxable_income)}. "
    )
    if tax.taxable_income <= 0:
        text += f"Income is inside the tax-free zone of {_d(zone)} ({_d(zone_left)} left)."
    elif over_zone:
        text += (
            f"The RMD alone is {_d(over_zone)} over the tax-free zone of {_d(zone)}, so the year "
            "is taxed whatever else happens."
        )
    else:
        text += f"Income is {_d(income_before - zone)} past the tax-free zone of {_d(zone)}."
    return IncomeWaterfall(
        rmd=rmd,
        taxable_social_security=tss,
        social_security=ti.social_security_benefits,
        conversions=conv,
        other_ordinary=other,
        preferential=pref,
        total_income=tax.total_income,
        adjustments=tax.adjustments,
        agi=tax.agi,
        standard_deduction=sd,
        senior_deduction=senior,
        tax_free_zone=zone,
        zone_left=zone_left,
        taxable_income=tax.taxable_income,
        income_tax=tax.income_tax,
        rmd_alone_over_zone=over_zone,
        explanation=text,
        thresholds=tuple(thresholds),
        nearest=nearest,
    )


def rmd_subject_balance(accounts: Sequence[Account]) -> Decimal:
    total = ZERO
    for a in accounts:
        if isinstance(a, TraditionalIra):
            total += a.balance
        elif isinstance(a, EmployerPlan):
            total += max(a.rmd_base, ZERO)
    return total


def rmd_outlook(
    rows: Sequence[YearRow],
    start_accounts: Sequence[Account],
    rmd_years: dict[str, int] | None,
    births: dict[str, date],
    rules_for: dict[int, TaxRules],
) -> RmdOutlook:
    years = tuple(
        RmdOutlookYear(
            year=r.year,
            rmd=r.rmd_required,
            rmd_base=r.rmd_base,
            divisor=(r.rmd_base / r.rmd_required).quantize(Decimal("0.01"))
            if r.rmd_required
            else None,
            tax_free_zone=r.waterfall.tax_free_zone,
            threshold_balance=cents(r.waterfall.tax_free_zone * r.rmd_base / r.rmd_required)
            if r.rmd_required
            else None,
            over=r.rmd_required > r.waterfall.tax_free_zone,
        )
        for r in rows
        if r.rmd_required
    )
    first = next((r for r in rows if r.rmd_required), None)
    owners_with_pretax = {
        a.owner for a in start_accounts if isinstance(a, (TraditionalIra, EmployerPlan))
    }
    first_year: int | None = first.year if first is not None else None
    owner: str | None = None
    if rmd_years:
        candidates = sorted(
            (y, o) for o, y in rmd_years.items() if o in owners_with_pretax and y <= rows[-1].year
        )
        if candidates:
            owner = candidates[0][1]
            if first_year is None:
                first_year = max(candidates[0][0], rows[0].year)
    now = rmd_subject_balance(start_accounts)
    threshold_year = next((y.year for y in years if y.over), None)
    if first_year is None or owner is None or first_year not in rules_for:
        return RmdOutlook(
            first_rmd_year=first_year,
            first_rmd_age=None,
            divisor_at_start=None,
            tax_free_zone_at_start=None,
            threshold_balance=None,
            threshold_balance_real=None,
            pretax_balance_now=now,
            pretax_at_first_rmd=None,
            threshold_year=threshold_year,
            years=years,
            explanation="No RMD year inside the projection.",
            rules={},
        )
    age = first_year - births[owner].year
    rules = rules_for[first_year]
    divisor = uniform_divisor(rules, age)
    row = next(r for r in rows if r.year == first_year)
    zone = row.waterfall.tax_free_zone
    threshold = cents(zone * divisor)
    real = cents(threshold / row.deflator)
    at_first = row.rmd_base if row.rmd_required else None
    text = (
        f"First RMD in {first_year} at age {age}: divisor {divisor}. Tax-free zone that year "
        f"{_d(zone)}, so an RMD-subject balance above {_d(zone)} x {divisor} = {_d(threshold)} "
        f"({_d(real)} in today's dollars) makes the RMD alone taxable. Today's pre-tax balance "
        f"is {_d(now)}"
        + (f"; projected {_d(at_first)} when RMDs start" if at_first is not None else "")
        + (
            f". The RMD alone exceeds the zone from {threshold_year}."
            if threshold_year is not None
            else ". The RMD alone never exceeds the zone in this plan."
        )
    )
    return RmdOutlook(
        first_rmd_year=first_year,
        first_rmd_age=age,
        divisor_at_start=divisor,
        tax_free_zone_at_start=zone,
        threshold_balance=threshold,
        threshold_balance_real=real,
        pretax_balance_now=now,
        pretax_at_first_rmd=at_first,
        threshold_year=threshold_year,
        years=years,
        explanation=text,
        rules={f"rmd.uniform_lifetime_table[{age}]": show(divisor)},
    )


def tax_outlook(rows: Sequence[YearRow]) -> TaxOutlook:
    retired = next((r for r in rows if not any(r.working.values())), None)
    first_retired = retired.year if retired is not None else None
    later = [r for r in rows if first_retired is not None and r.year >= first_retired]
    first_taxed = next((r.year for r in later if r.income_tax > 0), None)
    free = tuple(r.year for r in rows if r.income_tax <= 0)
    # Longest run of taxed retired years (the latest one on a tie).
    best: tuple[int, int] | None = None
    run_start: int | None = None
    for i, r in enumerate(later):
        if r.income_tax > 0:
            run_start = r.year if run_start is None else run_start
            end = r.year
            nxt = later[i + 1] if i + 1 < len(later) else None
            if nxt is None or nxt.income_tax <= 0:
                if best is None or end - run_start >= best[1] - best[0]:
                    best = (run_start, end)
                run_start = None
    if best is None:
        text = (
            "No income tax in any retired year: income stays inside the tax-free zone."
            if first_retired is not None
            else "Nobody retires inside the projection."
        )
        return TaxOutlook(
            first_retired_year=first_retired,
            first_taxed_retired_year=first_taxed,
            permanent_tax_year=None,
            taxed_until=None,
            tax_free_years=free,
            explanation=text,
        )
    start, end = best
    row = next(r for r in rows if r.year == start)
    cause = (
        "RMDs have started"
        if row.rmd_required
        else "withdrawals, Social Security and other income already pass the tax-free zone"
    )
    text = f"From {start} income tax is due every year ({cause}). In {start}: "
    text += row.waterfall.explanation
    if end < rows[-1].year:
        text += (
            f" It stops after {end}: by then the pre-tax accounts no longer push income past "
            "the zone."
        )
    if first_taxed is not None and first_taxed != start:
        text = f"Tax first appears in retirement in {first_taxed}. " + text
    return TaxOutlook(
        first_retired_year=first_retired,
        first_taxed_retired_year=first_taxed,
        permanent_tax_year=start,
        taxed_until=end,
        tax_free_years=free,
        explanation=text,
    )


__all__ = ["income_waterfall", "rmd_outlook", "rmd_subject_balance", "tax_outlook"]
