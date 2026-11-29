"""Taxable Social Security benefits: Publication 915, Worksheet 1 (IRC 86)."""

from __future__ import annotations

from decimal import Decimal

from planner_engine.rules.models import FilingStatus, SsTaxabilityAmounts, TaxRules
from planner_engine.tax.common import ZERO, Frozen, need, positive, show, whole_dollars


class SsTaxabilityResult(Frozen):
    """Worksheet 1 lines (exact, cents kept) and the taxable amount for Form 1040 line 6b."""

    lines: dict[str, Decimal]
    provisional_income: Decimal  # line 8: what is compared with the base amount
    base_amount: Decimal  # line 9
    adjusted_base_amount: Decimal  # line 9 + line 11
    method: str  # "tiers", "mfs_lived_with_spouse" or "none"
    taxable: Decimal  # line 19, rounded half up to whole dollars
    rules: dict[str, str]


def _amount(amounts: SsTaxabilityAmounts, status: FilingStatus, lived_with_spouse: bool) -> Decimal:
    if status is FilingStatus.MFS:
        return amounts.mfs_lived_with_spouse if lived_with_spouse else amounts.mfs_lived_apart
    value: Decimal = getattr(amounts, status.value)
    return value


def taxable_social_security(
    *,
    benefits: Decimal,
    other_income: Decimal,
    tax_exempt_interest: Decimal,
    exclusions: Decimal,
    adjustments: Decimal,
    status: FilingStatus,
    mfs_lived_with_spouse: bool,
    rules: TaxRules,
) -> SsTaxabilityResult:
    """Pub. 915 (2026) Worksheet 1.

    `other_income` is line 3 (Form 1040 lines 1z, 2b, 3b, 4b, 5b, 7a and 8, so after the FEIE's
    negative line 8 entry); `exclusions` is line 5 (Form 2555 lines 45 and 50 added back);
    `adjustments` is line 7 (Schedule 1 lines 11-20, 23, 25). Married filing separately and living
    with the spouse skips the tiers: 85% of line 8, capped at 85% of benefits.
    """
    ss = rules.federal.ss_taxability
    year = rules.tax_year
    base_amounts = need(ss.base_amount, "federal.ss_taxability.base_amount", year, "ss_taxability")
    adjusted_amounts = need(
        ss.adjusted_base_amount, "federal.ss_taxability.adjusted_base_amount", year, "ss_taxability"
    )
    half = need(
        ss.first_tier_inclusion_rate,
        "federal.ss_taxability.first_tier_inclusion_rate",
        year,
        "ss_taxability",
    )
    most = need(
        ss.max_inclusion_rate, "federal.ss_taxability.max_inclusion_rate", year, "ss_taxability"
    )
    base = _amount(base_amounts, status, mfs_lived_with_spouse)
    adjusted = _amount(adjusted_amounts, status, mfs_lived_with_spouse)
    used = {
        "federal.ss_taxability.base_amount": show(base),
        "federal.ss_taxability.adjusted_base_amount": show(adjusted),
        "federal.ss_taxability.first_tier_inclusion_rate": show(half),
        "federal.ss_taxability.max_inclusion_rate": show(most),
    }

    lines: dict[str, Decimal] = {"1": benefits, "2": benefits * half}
    lines["3"] = other_income
    lines["4"] = tax_exempt_interest
    lines["5"] = exclusions
    lines["6"] = lines["2"] + lines["3"] + lines["4"] + lines["5"]
    lines["7"] = adjustments

    def result(method: str, provisional: Decimal, taxable: Decimal) -> SsTaxabilityResult:
        return SsTaxabilityResult(
            lines=lines,
            provisional_income=provisional,
            base_amount=base,
            adjusted_base_amount=adjusted,
            method=method,
            taxable=whole_dollars(taxable),
            rules=used,
        )

    if benefits <= 0 or not lines["7"] < lines["6"]:
        return result("none", positive(lines["6"] - lines["7"]), ZERO)
    lines["8"] = lines["6"] - lines["7"]
    lines["18"] = benefits * most
    if status is FilingStatus.MFS and mfs_lived_with_spouse:
        lines["17"] = lines["8"] * most
        lines["19"] = min(lines["17"], lines["18"])
        return result("mfs_lived_with_spouse", lines["8"], lines["19"])

    lines["9"] = base
    if not lines["9"] < lines["8"]:
        return result("none", lines["8"], ZERO)
    lines["10"] = lines["8"] - lines["9"]
    lines["11"] = adjusted - base
    lines["12"] = positive(lines["10"] - lines["11"])
    lines["13"] = min(lines["10"], lines["11"])
    lines["14"] = lines["13"] * half
    lines["15"] = min(lines["2"], lines["14"])
    lines["16"] = lines["12"] * most
    lines["17"] = lines["15"] + lines["16"]
    lines["19"] = min(lines["17"], lines["18"])
    return result("tiers", lines["8"], lines["19"])
