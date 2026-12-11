"""Top-level federal income tax for one household-year: `compute_federal_tax`.

Order (Form 1040): Form 2555 (each person) -> income lines -> taxable Social Security (Pub. 915)
-> AGI -> deductions
(standard or itemized, then the Schedule 1-A senior deduction) -> taxable income -> line 16 tax
(Tax Table / Tax Computation Worksheet, QDCG worksheet, Foreign Earned Income Tax Worksheet)
-> NIIT (Form 8960) -> total.

Rounding: each input amount is rounded half up to whole dollars as it enters its form line; taxable
Social Security, the senior deduction and NIIT are rounded where their forms enter them; the line
16 tax keeps cents through its worksheets and is rounded once. Not modelled here: AMT, credits
(including the foreign tax credit), additional Medicare tax, self-employment tax, the dependent
standard deduction, the OBBBA itemized deduction limit for the 37% bracket (flagged in the trace),
capital loss carryovers, lump-sum SS elections and state tax.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Literal

from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.capital_gains import (
    CapitalGains,
    CollectiblesTax,
    PreferentialTax,
    collectibles_tax,
    ltcg_brackets,
    net_capital_gains,
    qdcg_worksheet,
)
from planner_engine.tax.common import (
    ZERO,
    Frozen,
    NearThreshold,
    TraceEntry,
    positive,
    show,
    whole_dollars,
)
from planner_engine.tax.deductions import (
    SeniorDeductionResult,
    StandardDeductionResult,
    senior_deduction,
    standard_deduction,
)
from planner_engine.tax.feie import FeieStacking, Form2555Result, feie_stacked_tax, form_2555
from planner_engine.tax.inputs import TaxInput
from planner_engine.tax.niit import NiitResult, net_investment_income_tax
from planner_engine.tax.ordinary import bracket_rate, ordinary_brackets, regular_tax
from planner_engine.tax.social_security import SsTaxabilityResult, taxable_social_security

# How close (in dollars) an amount must be to a threshold to be reported as "near". A display
# setting for the trace, not a tax rule.
DEFAULT_NEAR_MARGIN = Decimal(1000)


class TaxResult(Frozen):
    tax_year: int
    filing_status: FilingStatus
    projected_rule: bool  # computed with projected (inflation-indexed) rule values

    capital_gains: CapitalGains
    social_security: SsTaxabilityResult | None  # None when there are no benefits
    taxable_social_security: Decimal  # line 6b
    total_income: Decimal  # line 9
    adjustments: Decimal  # line 10, including the foreign housing deduction
    agi: Decimal  # line 11
    magi: Decimal  # Schedule 1-A line 3: AGI + Form 2555 lines 45 and 50

    form_2555: dict[str, Form2555Result]  # by owner ("taxpayer", "spouse"), when facts are given
    foreign_exclusion: Decimal  # Schedule 1 line 8d (Form 2555 line 45, both spouses)
    housing_deduction: Decimal  # Schedule 1 line 24j (Form 2555 line 50, both spouses)

    standard_deduction: StandardDeductionResult
    itemized_deductions: Decimal | None
    deduction_kind: Literal["standard", "itemized"]
    deduction: Decimal  # line 12
    senior_deduction: SeniorDeductionResult  # line 13b (Schedule 1-A line 37)
    taxable_income: Decimal  # line 15

    qdcg: PreferentialTax | None
    # The 28% rate (collectibles) gain taxed on top of the rest; None when there is none.
    collectibles: CollectiblesTax | None = None
    feie: FeieStacking | None
    ordinary_tax: Decimal  # line 16 tax less the 15%/20% preferential part (cents kept)
    preferential_tax: Decimal  # QDCG lines 18 + 21 when the worksheet is used (cents kept)
    income_tax: Decimal  # line 16, whole dollars
    niit: NiitResult  # Schedule 2 line 12
    # Schedule 2 line 8: Form 5329 line 4 (10% of line 3) plus any 72(t)(4) SEPP recapture.
    additional_tax_on_early_distributions: Decimal = ZERO
    total_tax: Decimal  # income_tax + niit + additional_tax_on_early_distributions

    marginal_ordinary_rate: Decimal  # bracket rate of the top dollar of ordinary taxable income
    marginal_preferential_rate: Decimal | None  # LTCG/QD rate at the top of the stack, if any

    trace: list[TraceEntry]
    near_thresholds: list[NearThreshold]


def _features(tax: TaxInput) -> list[Feature]:
    features = [Feature.FEDERAL_INCOME_TAX, Feature.NIIT]
    if tax.social_security_benefits > 0:
        features.append(Feature.SS_TAXABILITY)
    if tax.foreign_earned_income:
        features.append(Feature.FEIE)
    if tax.early_distributions_subject_to_additional_tax > 0:
        features.append(Feature.EARLY_DISTRIBUTIONS)
    if tax.collectible_gain > 0:
        features.append(Feature.COLLECTIBLES)
    return features


def compute_federal_tax(
    tax: TaxInput, rules: TaxRules, *, near_margin: Decimal = DEFAULT_NEAR_MARGIN
) -> TaxResult:
    """Federal income tax plus NIIT for one household-year. Pure; raises `RulesBlockedError` if a
    rule value the household needs is null."""
    check_runnable(rules, _features(tax))
    status = tax.filing_status
    w = whole_dollars
    trace: list[TraceEntry] = []
    near: list[NearThreshold] = []

    def check_near(rule: str, label: str, threshold: Decimal, amount: Decimal) -> None:
        if abs(amount - threshold) <= near_margin:
            near.append(NearThreshold(rule=rule, label=label, threshold=threshold, amount=amount))

    # --- Form 2555 --------------------------------------------------------------------------------
    forms: dict[str, Form2555Result] = {
        f.owner: form_2555(f, rules) for f in tax.foreign_earned_income
    }
    if forms:
        excluded = sum((w(f.total_exclusion) for f in forms.values()), ZERO)
        housing_deduction = sum((w(f.housing_deduction) for f in forms.values()), ZERO)
        niit_addback = sum((w(f.niit_magi_addback) for f in forms.values()), ZERO)
        for f in forms.values():
            trace.extend(f.trace)
    else:  # a precomputed exclusion is taken as Form 2555 line 42 = line 45
        excluded = niit_addback = w(tax.foreign_earned_income_exclusion)
        housing_deduction = ZERO
    if excluded or housing_deduction:
        trace.append(
            TraceEntry(
                step="feie_limits",
                description=(
                    "Excluded income: no deduction, exclusion or credit definitely related to it "
                    "(Form 2555 line 44, FEITW line 2b), no foreign tax credit on it and no "
                    "additional child tax credit or earned income credit with an exclusion; the "
                    "standard deduction is not reduced (Pub. 54 ch. 5). Excluded income is not "
                    "compensation for IRA or Roth IRA contributions."
                ),
                lines={"s1_8d": excluded, "s1_24j": housing_deduction},
            )
        )

    # --- income lines ----------------------------------------------------------------------------
    wages = w(tax.wages)
    business = w(tax.self_employment_income)
    interest = w(tax.taxable_interest)
    exempt_interest = w(tax.tax_exempt_interest)
    dividends = w(tax.ordinary_dividends)
    qualified = w(tax.qualified_dividends)
    distributions = w(tax.retirement_distributions) + w(tax.roth_conversions)
    benefits = w(tax.social_security_benefits)
    adjustments = w(tax.adjustments) + housing_deduction  # Schedule 1 line 26
    collectible = w(tax.collectible_gain)  # Schedule D line 18 (28% rate gain), part of line 15
    gains = net_capital_gains(
        w(tax.short_term_capital_gain), w(tax.long_term_capital_gain) + collectible, status, rules
    )
    trace.append(
        TraceEntry(
            step="capital_gains",
            description="Schedule D netting; a net loss is limited (IRC 1211(b))",
            rules={"federal.capital_loss_limit": show(gains.loss_limit)},
            lines={
                "schedule_d_16_net": gains.net,
                "form_1040_7a": gains.included,
                "net_capital_gain": gains.net_capital_gain,
            },
        )
    )
    # Schedule 1 line 10: business income (line 3) less the exclusion (line 8d, negative income)
    rental = w(tax.rental_income)
    recapture = w(tax.unrecaptured_section_1250_gain)
    other_income = business - excluded + rental + recapture
    before_ss = wages + interest + dividends + distributions + gains.included + other_income

    # --- Social Security -------------------------------------------------------------------------
    ss: SsTaxabilityResult | None = None
    if benefits > 0:
        ss = taxable_social_security(
            benefits=benefits,
            other_income=before_ss,
            tax_exempt_interest=exempt_interest,
            exclusions=excluded + housing_deduction,  # Pub. 915 Worksheet 1 line 5
            adjustments=adjustments,
            status=status,
            mfs_lived_with_spouse=tax.mfs_lived_with_spouse,
            rules=rules,
        )
        trace.append(
            TraceEntry(
                step="ss_taxability",
                description=f"Pub. 915 Worksheet 1 ({ss.method})",
                rules=ss.rules,
                lines=ss.lines,
            )
        )
        if ss.method != "mfs_lived_with_spouse":
            rule = "federal.ss_taxability"
            check_near(f"{rule}.base_amount", "SS 50% tier", ss.base_amount, ss.provisional_income)
            check_near(
                f"{rule}.adjusted_base_amount",
                "SS 85% tier",
                ss.adjusted_base_amount,
                ss.provisional_income,
            )

    taxable_ss = ss.taxable if ss is not None else ZERO
    total_income = before_ss + taxable_ss
    agi = total_income - adjustments
    magi = agi + excluded + housing_deduction  # Schedule 1-A lines 2b and 2c
    niit_magi = agi + niit_addback  # Form 8960 line 13 MAGI Worksheet line 2
    trace.append(
        TraceEntry(
            step="agi",
            description="Form 1040 lines 1z-11",
            lines={
                "1z": wages,
                "2a": exempt_interest,
                "2b": interest,
                "3a": qualified,
                "3b": dividends,
                "4b_5b": distributions,
                "6a": benefits,
                "6b": taxable_ss,
                "7a": gains.included,
                "8": other_income,
                "s1_3": business,
                **({"s1_5_rental": rental} if rental else {}),
                **({"unrecaptured_1250": recapture} if recapture else {}),
                "9": total_income,
                "10": adjustments,
                "11": agi,
                "magi": magi,
            },
        )
    )

    # --- deductions ------------------------------------------------------------------------------
    std = standard_deduction(status, tax.persons, rules)
    itemized = w(tax.itemized_deductions) if tax.itemized_deductions is not None else None
    kind: Literal["standard", "itemized"] = (
        "itemized" if itemized is not None and itemized > std.amount else "standard"
    )
    deduction = itemized if kind == "itemized" and itemized is not None else std.amount
    trace.append(
        TraceEntry(
            step="deduction",
            description=f"Line 12: the larger of standard and itemized ({kind} used)",
            rules=std.rules,
            lines={
                "standard": std.amount,
                "additional_count": Decimal(std.additional_count),
                "itemized": itemized if itemized is not None else ZERO,
                "12": deduction,
            },
        )
    )
    senior = senior_deduction(status=status, persons=tax.persons, magi=magi, rules=rules)
    if senior.eligible_count:
        trace.append(
            TraceEntry(
                step="senior_deduction",
                description="Schedule 1-A Part V, per qualifying person",
                rules=senior.rules,
                lines={
                    "31": senior.magi,
                    "32": senior.threshold,
                    "33": senior.excess,
                    "34": senior.reduction,
                    "35": senior.per_person,
                    "37": senior.amount,
                },
            )
        )
        rule = "federal.senior_deduction.phaseout_magi_threshold"
        check_near(rule, "Senior deduction phase-out starts", senior.threshold, magi)
        if senior.full_phaseout_magi is not None:
            check_near(rule, "Senior deduction fully phased out", senior.full_phaseout_magi, magi)
    taxable_income = positive(agi - deduction - senior.amount)

    # --- line 16 tax -----------------------------------------------------------------------------
    # The collectibles gain is taxed after the 0/15/20% layers (IRC 1(h)(1)(F)): what it is of the
    # net capital gain, inside taxable income, leaves the QDCG worksheet.
    coll_gain = positive(min(collectible, gains.net_capital_gain, taxable_income))
    coll: CollectiblesTax | None = None
    other_gain = gains.net_capital_gain - coll_gain
    has_preferential = qualified > 0 or other_gain > 0
    qdcg: PreferentialTax | None = None
    feie: FeieStacking | None = None
    form_2555_amounts = excluded + housing_deduction  # FEITW line 2a
    if form_2555_amounts > 0:
        feie = feie_stacked_tax(
            taxable_income=taxable_income,
            form_2555_amounts=form_2555_amounts,
            disallowed=w(tax.feie_disallowed_itemized_deductions),
            qualified_dividends=qualified,
            net_capital_gain=other_gain,  # a collectibles gain is taxed as ordinary here
            status=status,
            rules=rules,
        )
        qdcg = feie.qdcg
        line_16 = feie.tax
        stack_top = feie.lines["3"] if taxable_income > 0 else ZERO
        trace.append(
            TraceEntry(
                step="feie_stacking",
                description="Foreign Earned Income Tax Worksheet: tax(line 3) - tax(line 2c)",
                lines={**feie.lines, "capital_gain_excess": feie.capital_gain_excess},
            )
        )
    elif has_preferential:
        qdcg = qdcg_worksheet(
            taxable_income=taxable_income - coll_gain,
            qualified_dividends=qualified,
            net_capital_gain=other_gain,
            status=status,
            rules=rules,
        )
        line_16 = qdcg.tax
        stack_top = taxable_income - coll_gain
    else:
        line_16 = regular_tax(taxable_income - coll_gain, status, rules)
        stack_top = taxable_income - coll_gain
    if coll_gain > 0 and form_2555_amounts <= 0:
        base = qdcg.ordinary_amount if qdcg is not None and qdcg.used_worksheet else stack_top
        coll = collectibles_tax(gain=coll_gain, ordinary_base=base, status=status, rules=rules)
        line_16 += coll.tax
        trace.append(
            TraceEntry(
                step="collectibles_gain",
                description=(
                    "Collectibles (28% rate) gain: taxed at the ordinary rates but never above "
                    "28% (IRC 1(h)(1)(F), Schedule D line 18); the lower of 28% of the gain and "
                    "the gain stacked on ordinary income at the ordinary rates, added to line 16"
                ),
                rules={"federal.collectibles_max_rate": show(coll.max_rate)},
                lines={
                    "collectible_gain_taxed": coll.gain,
                    "ordinary_base": coll.ordinary_base,
                    "tax_at_28": coll.tax_at_cap,
                    "tax_at_ordinary_rates": coll.tax_at_ordinary,
                    "collectibles_tax": coll.tax,
                    "rate_applied": coll.rate_applied,
                },
            )
        )
    elif coll_gain > 0:
        trace.append(
            TraceEntry(
                step="not_modelled",
                description="Collectibles gain with the foreign earned income exclusion: the gain "
                "is taxed at ordinary rates in the Form 2555 stacking, without the 28% cap; tax "
                "may be overstated",
            )
        )

    brackets = ordinary_brackets(rules, status)
    preferential_tax = ZERO
    marginal_pref: Decimal | None = None
    ordinary_top = stack_top
    if qdcg is not None:
        lt = ltcg_brackets(rules, status)
        trace.append(
            TraceEntry(
                step="qdcg_worksheet",
                description="Qualified Dividends and Capital Gain Tax Worksheet",
                rules={"federal.ltcg_qd_brackets": show([b.model_dump(mode="json") for b in lt])},
                lines={f"line_{k}": v for k, v in qdcg.lines.items()},
            )
        )
        if qdcg.used_worksheet:
            preferential_tax = qdcg.preferential_tax
            ordinary_top = qdcg.ordinary_amount
            if qdcg.lines["10"] > 0:
                marginal_pref = bracket_rate(qdcg.lines["1"], lt)
        for b in lt[1:]:
            check_near(
                "federal.ltcg_qd_brackets", f"LTCG/QD {b.rate:.0%} rate starts", b.over, stack_top
            )
    if stack_top > 0:
        for b in brackets[1:]:
            check_near(
                "federal.ordinary_brackets", f"{b.rate:.0%} bracket starts", b.over, ordinary_top
            )
    income_tax = w(line_16)
    trace.append(
        TraceEntry(
            step="income_tax",
            description="Form 1040 line 16 (Tax Table below the cut-off, else the formula)",
            rules={
                "federal.ordinary_brackets": show([b.model_dump(mode="json") for b in brackets]),
                "federal.tax_table": show(rules.federal.tax_table.value),
            },
            lines={"15": taxable_income, "16_exact": line_16, "16": income_tax},
        )
    )
    if (
        itemized is not None
        and kind == "itemized"
        and bracket_rate(ordinary_top, brackets) == max(b.rate for b in brackets)
    ):
        trace.append(
            TraceEntry(
                step="not_modelled",
                description="Itemizing in the top bracket: the OBBBA itemized deduction "
                "limitation (IRC 68 from 2026) is not modelled; tax may be understated",
            )
        )

    # --- NIIT ------------------------------------------------------------------------------------
    niit = net_investment_income_tax(
        net_investment_income=interest + dividends + gains.included + rental + recapture,
        magi=niit_magi,
        status=status,
        rules=rules,
    )
    trace.append(
        TraceEntry(
            step="niit",
            description="Form 8960: rate x smaller of NII or MAGI over the threshold",
            rules=niit.rules,
            lines={
                "12_nii": niit.net_investment_income,
                "13_magi": niit.magi,
                "14_threshold": niit.threshold,
                "15_excess": niit.excess_magi,
                "17_tax": niit.tax,
            },
        )
    )
    check_near("federal.niit.threshold", "NIIT threshold", niit.threshold, niit_magi)

    # --- Form 5329 / Schedule 2 line 8 -----------------------------------------------------------
    additional = ZERO
    subject = w(tax.early_distributions_subject_to_additional_tax)
    recapture = w(tax.sepp_recapture_tax)
    if subject or recapture:
        rate = rules.distributions.early.additional_tax_rate.value
        assert rate is not None  # checked by check_runnable when subject > 0
        line_4 = w(subject * rate) if subject else ZERO
        additional = line_4 + recapture
        trace.append(
            TraceEntry(
                step="additional_tax_early_distributions",
                description="Form 5329 Part I: rate x early distributions no exception covers, "
                "plus 72(t)(4) SEPP recapture (deferral interest not modelled); Schedule 2 line 8",
                rules={"distributions.early.additional_tax_rate": show(rate)},
                lines={
                    "5329_3": subject,
                    "5329_4": line_4,
                    "recapture": recapture,
                    "s2_8": additional,
                },
            )
        )

    return TaxResult(
        tax_year=rules.tax_year,
        filing_status=status,
        projected_rule=rules.status == "projected",
        capital_gains=gains,
        social_security=ss,
        taxable_social_security=taxable_ss,
        total_income=total_income,
        adjustments=adjustments,
        agi=agi,
        magi=magi,
        form_2555=forms,
        foreign_exclusion=excluded,
        housing_deduction=housing_deduction,
        standard_deduction=std,
        itemized_deductions=itemized,
        deduction_kind=kind,
        deduction=deduction,
        senior_deduction=senior,
        taxable_income=taxable_income,
        qdcg=qdcg,
        collectibles=coll,
        feie=feie,
        ordinary_tax=line_16 - preferential_tax,
        preferential_tax=preferential_tax,
        income_tax=income_tax,
        niit=niit,
        additional_tax_on_early_distributions=additional,
        total_tax=income_tax + niit.tax + additional,
        marginal_ordinary_rate=bracket_rate(ordinary_top, brackets) if stack_top > 0 else ZERO,
        marginal_preferential_rate=marginal_pref,
        trace=trace,
        near_thresholds=near,
    )
