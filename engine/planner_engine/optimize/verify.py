"""Check a projection against conversion limits, year by year, from the projection's own rows.

This is independent of the step's search for each year's amount: it reads the final figures of
every year and compares them with the dollar limits of the rule tables, so the optimizer can
re-verify the plan it picks (CLAUDE.md: report any breach, never assume one away).

- bracket: ordinary taxable income (taxable income less qualified dividends and net long-term
  gains) over the top of the bracket of that year.
- irmaa: IRMAA MAGI of tax year Y over the last dollar under the tier, in the table of premium
  year Y + lookback, for years whose premium year has someone on Medicare (from 65).
- aca_cliff: the ACA result is "over the cliff". aca_cap (`aca_fpl_pct`, which wins over the
  `aca_cliff` bool): ACA MAGI over that share of the poverty line less the buffer, in years with
  an ACA result. medicaid: someone in the adult group is over
  the income line.
- max_per_year: the conversion is over the cap (start-year dollars, indexed).
The tax-from-taxable limit has no year figure to check; the step enforces it.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.optimize.models import Breach
from planner_engine.projection.models import ProjectionResult, Scenario, YearRow
from planner_engine.projection.run import RuleBook, medicare_start
from planner_engine.rules.models import TaxRules
from planner_engine.strategies.ceilings import bracket_ceiling, irmaa_ceiling
from planner_engine.strategies.models import CEILING_LABELS, ConversionLimits
from planner_engine.tax.common import whole_dollars


def ordinary_taxable_income(row: YearRow) -> Decimal:
    preferential = row.income.qualified_dividends + max(row.income.capital_gains, ZERO)
    return max(row.taxable_income - min(row.taxable_income, preferential), ZERO)


def year_limits(
    scenario: Scenario, limits: ConversionLimits, book: RuleBook, year: int
) -> dict[str, tuple[str, Decimal]]:
    """Constraint key -> (label, dollar limit) for the year (ACA/Medicaid read the row)."""
    rules = book.for_year(year)
    status = scenario.filing_status
    out: dict[str, tuple[str, Decimal]] = {}
    if limits.bracket is not None:
        c = bracket_ceiling(limits.bracket, rules, status)
        out["bracket"] = (f"ordinary taxable income <= {CEILING_LABELS[limits.bracket]}", c.limit)
    if limits.irmaa_tier is not None:
        lookback = rules.irmaa.magi_lookback_years.value or 0
        premium = year + lookback
        if any(medicare_start(p.birth_date)[0] <= premium for p in scenario.people.values()):
            c = irmaa_ceiling(limits.irmaa_tier, book.for_year(premium), status)
            out["irmaa"] = (
                f"IRMAA MAGI under tier {limits.irmaa_tier} (premiums {premium})",
                c.limit,
            )
    if limits.max_per_year is not None:
        index = (Decimal(1) + scenario.assumptions.inflation) ** (year - scenario.start_year)
        out["max_per_year"] = ("conversion <= max per year", cents(limits.max_per_year * index))
    return out


def breaches(
    scenario: Scenario,
    result: ProjectionResult,
    limits: ConversionLimits,
    verified_rules: Sequence[TaxRules],
    *,
    book: RuleBook | None = None,
) -> list[Breach]:
    book = book or RuleBook(verified_rules, scenario.assumptions.inflation)
    out: list[Breach] = []
    for row in result.rows:
        y = row.year
        lim = year_limits(scenario, limits, book, y)
        if "bracket" in lim:
            label, limit = lim["bracket"]
            v = ordinary_taxable_income(row)
            if v > limit:
                out.append(_b(y, "bracket", label, v, limit, row))
        if "irmaa" in lim:
            label, limit = lim["irmaa"]
            v = row.cliffs.magi["irmaa"]
            if v > limit:
                out.append(_b(y, "irmaa", label, v, limit, row))
        if "max_per_year" in lim:
            label, limit = lim["max_per_year"]
            if row.conversions > limit:
                out.append(_b(y, "max_per_year", label, row.conversions, limit, row))
        aca = row.cliffs.aca
        if limits.aca_fpl_pct is not None and aca is not None:
            cap = max(
                whole_dollars(Decimal(limits.aca_fpl_pct) / 100 * aca.poverty_line)
                - limits.aca_buffer_usd,
                ZERO,
            )
            if aca.household_income > cap:
                label = f"ACA MAGI under {limits.aca_fpl_pct}% of the poverty line" + (
                    f" less ${limits.aca_buffer_usd:,} buffer" if limits.aca_buffer_usd else ""
                )
                out.append(_b(y, "aca_cap", label, aca.household_income, cap, row))
        elif limits.aca_cliff and aca is not None and aca.status == "over_cliff":
            room = aca.headroom
            out.append(
                _b(
                    y,
                    "aca_cliff",
                    "ACA MAGI under the subsidy cliff",
                    aca.household_income,
                    room.threshold if room is not None and room.threshold is not None else ZERO,
                    row,
                )
            )
        med = row.cliffs.medicaid
        if (
            limits.medicaid
            and med is not None
            and any(p.status == "over_income" for p in med.people)
        ):
            out.append(
                _b(
                    y,
                    "medicaid",
                    "Medicaid MAGI under the adult-group line",
                    med.household_income,
                    med.income_limit,
                    row,
                )
            )
    return out


def _b(year: int, key: str, label: str, value: Decimal, limit: Decimal, row: YearRow) -> Breach:
    return Breach.model_validate(
        {
            "year": year,
            "constraint": key,
            "label": label,
            "value": value,
            "limit": limit,
            "conversion": row.conversions,
        }
    )


def mark_unavoidable(found: Sequence[Breach], reference: Sequence[Breach]) -> list[Breach]:
    """Flag breaches the plan without conversions has too (same year and constraint)."""
    ref = {(b.year, b.constraint) for b in reference}
    return [
        b.model_copy(update={"unavoidable": (b.year, b.constraint) in ref and b.conversion == 0})
        for b in found
    ]


__all__ = ["breaches", "mark_unavoidable", "ordinary_taxable_income", "year_limits"]
