"""Standard deduction (with the 65+/blind additions), itemized choice and the senior deduction."""

from __future__ import annotations

from decimal import Decimal

from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.tax.common import ZERO, Frozen, need, positive, show, whole_dollars
from planner_engine.tax.inputs import Person

MARRIED_STATUSES = frozenset({FilingStatus.MFJ, FilingStatus.MFS, FilingStatus.QSS})


class StandardDeductionResult(Frozen):
    base: Decimal
    additional_each: Decimal
    additional_count: int  # one per person per condition (65 or older, blind)
    amount: Decimal
    rules: dict[str, str]


def standard_deduction(
    status: FilingStatus, persons: tuple[Person, ...], rules: TaxRules
) -> StandardDeductionResult:
    """Base standard deduction plus the IRC 63(f) additional amount per condition.

    The married amount applies to joint, separate and surviving-spouse returns, the unmarried amount
    to single and head of household (Rev. Proc. 2025-32 sec. 4.14(3)). `persons` are the
    taxpayer and, on a joint return, the spouse. The dependent's limited deduction is not modelled.
    All amounts are whole dollars already.
    """
    sd = rules.federal.standard_deduction
    year = rules.tax_year
    p = "federal.standard_deduction"
    f = "federal_income_tax"
    base = need(sd.base, f"{p}.base", year, f).get(status)
    if status in MARRIED_STATUSES:
        key = "additional_aged_or_blind_married"
        each = need(sd.additional_aged_or_blind_married, f"{p}.{key}", year, f)
    else:
        key = "additional_aged_or_blind_unmarried"
        each = need(sd.additional_aged_or_blind_unmarried, f"{p}.{key}", year, f)
    min_age = need(sd.additional_aged_minimum_age, f"{p}.additional_aged_minimum_age", year, f)
    count = sum(int(x.age >= min_age) + int(x.blind) for x in persons)
    return StandardDeductionResult(
        base=base,
        additional_each=each,
        additional_count=count,
        amount=base + each * count,
        rules={
            f"{p}.base": show(base),
            f"{p}.{key}": show(each),
            f"{p}.additional_aged_minimum_age": show(min_age),
        },
    )


class SeniorDeductionResult(Frozen):
    """Schedule 1-A Part V, lines 31-37."""

    in_effect: bool  # tax year inside the deduction's years
    eligible_count: int
    magi: Decimal  # line 31 (Part I line 3: AGI + FEIE/housing exclusions)
    threshold: Decimal  # line 32
    excess: Decimal  # line 33
    reduction: Decimal  # line 34, exact
    per_person: Decimal  # line 35, rounded half up to whole dollars
    amount: Decimal  # line 37
    full_phaseout_magi: Decimal | None  # MAGI at which line 35 reaches zero
    rules: dict[str, str]


def senior_deduction(
    *, status: FilingStatus, persons: tuple[Person, ...], magi: Decimal, rules: TaxRules
) -> SeniorDeductionResult:
    """OBBBA enhanced deduction for seniors (IRC 151(f)), 2025 Schedule 1-A Part V.

    $6,000 per person aged 65+ with a valid SSN, each reduced by 6% of MAGI over $75,000
    ($150,000 joint): the reduction applies to each person's amount (line 35 is entered once per
    qualifying spouse on lines 36a/36b). Married filing separately cannot claim it. Line 34 keeps
    cents; line 35 is rounded half up to whole dollars.
    """
    sen = rules.federal.senior_deduction
    year = rules.tax_year
    p = "federal.senior_deduction"
    f = "senior_deduction"
    first = need(sen.first_tax_year, f"{p}.first_tax_year", year, f)
    last = need(sen.last_tax_year, f"{p}.last_tax_year", year, f)
    used = {f"{p}.first_tax_year": show(first), f"{p}.last_tax_year": show(last)}
    in_effect = first <= year <= last
    eligible = 0
    if in_effect:
        min_age = need(sen.minimum_age, f"{p}.minimum_age", year, f)
        joint_only = need(sen.married_must_file_jointly, f"{p}.married_must_file_jointly", year, f)
        ssn_needed = need(sen.requires_valid_ssn, f"{p}.requires_valid_ssn", year, f)
        used[f"{p}.minimum_age"] = show(min_age)
        used[f"{p}.married_must_file_jointly"] = show(joint_only)
        used[f"{p}.requires_valid_ssn"] = show(ssn_needed)
        if not (joint_only and status is FilingStatus.MFS):
            eligible = sum(
                1 for x in persons if x.age >= min_age and (x.has_valid_ssn or not ssn_needed)
            )
    if eligible == 0:
        return SeniorDeductionResult(
            in_effect=in_effect,
            eligible_count=0,
            magi=magi,
            threshold=ZERO,
            excess=ZERO,
            reduction=ZERO,
            per_person=ZERO,
            amount=ZERO,
            full_phaseout_magi=None,
            rules=used,
        )
    amount = need(sen.amount_per_eligible_person, f"{p}.amount_per_eligible_person", year, f)
    thresholds = need(sen.phaseout_magi_threshold, f"{p}.phaseout_magi_threshold", year, f)
    rate = need(sen.phaseout_rate, f"{p}.phaseout_rate", year, f)
    threshold = thresholds.joint if status is FilingStatus.MFJ else thresholds.other
    used[f"{p}.amount_per_eligible_person"] = show(amount)
    used[f"{p}.phaseout_magi_threshold"] = show(threshold)
    used[f"{p}.phaseout_rate"] = show(rate)
    excess = positive(magi - threshold)
    reduction = excess * rate
    per_person = whole_dollars(positive(amount - reduction))
    return SeniorDeductionResult(
        in_effect=True,
        eligible_count=eligible,
        magi=magi,
        threshold=threshold,
        excess=excess,
        reduction=reduction,
        per_person=per_person,
        amount=per_person * eligible,
        full_phaseout_magi=threshold + amount / rate if rate > 0 else None,
        rules=used,
    )
