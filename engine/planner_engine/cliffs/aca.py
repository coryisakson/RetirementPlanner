"""ACA premium tax credit (IRC 36B), computed the way Form 8962 does it.

Form 8962 instructions (2025), followed line by line:
- Line 5 (Worksheet 2): household income / poverty line; "Do not round; instead, multiply this
  number by 100 ... and then drop any numbers after the decimal point". "More than 400%" is
  entered as 401 (no credit while the 400% limit is in force).
- Line 7: the applicable figure for the line 5 percentage. The IRS Table 2 is the Rev. Proc.
  applicable-percentage table, rising linearly within each band from the initial to the final
  percentage (Rev. Proc. 2025-25 sec. 3.01; 26 CFR 1.36B-3(g)), rounded to four decimals.
- Line 8a: household income x line 7, "rounded to the nearest whole dollar"; line 8b: 8a / 12,
  rounded the same way.
- Line 11 (full year, nothing changed) or lines 12-23 (monthly): credit = the lesser of the
  enrollment premium (column a) and the benchmark SLCSP premium (column b) less the contribution
  (column c), not below zero.

Eligibility handled here: household income from `lower_limit_fpl` (100%) up to `upper_limit_fpl`
(400%) while `subsidy_cliff` is on; married filing separately cannot take the credit (26 CFR
1.36B-2(b)(2); the domestic-abuse exception is not modelled). People eligible for Medicaid are
not in the coverage family (26 CFR 1.36B-2(c)(2)); the caller leaves them out. Not modelled:
the below-100% exceptions (Marketplace estimate, lawfully present aliens), employer-coverage
affordability, APTC received during the year and its reconciliation (the result is the final
credit; whether excess APTC repayment is capped is reported from the rules).
"""

from __future__ import annotations

from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import Cents, cents
from planner_engine.cliffs.common import Headroom, headroom, poverty_line
from planner_engine.locations.models import FplArea
from planner_engine.rules.models import AcaBand, FilingStatus, TaxRules
from planner_engine.rules.requirements import Feature, check_runnable
from planner_engine.tax.common import ZERO, Frozen, TraceEntry, positive, show, whole_dollars

FIGURE = Decimal("0.0001")
Month = Annotated[int, Field(ge=1, le=12)]


class AcaMember(Frozen):
    """One person in the coverage family: the months enrolled and their annual premiums.

    `slcsp_annual` is the person's share of the benchmark (second-lowest-cost silver) plan for a
    full year, a user input; `premium_annual` is the plan actually bought (defaults to the
    benchmark).
    """

    owner: str
    months: tuple[Month, ...] = tuple(range(1, 13))
    slcsp_annual: Cents
    premium_annual: Cents | None = None

    @model_validator(mode="after")
    def _months(self) -> Self:
        if not self.months or len(set(self.months)) != len(self.months):
            raise ValueError("months must be distinct and at least one")
        return self

    @property
    def premium(self) -> Decimal:
        return self.slcsp_annual if self.premium_annual is None else self.premium_annual


class AcaInput(Frozen):
    tax_year: int
    household_income: Decimal  # ACA MAGI of the tax family (Form 8962 line 3)
    household_size: Annotated[int, Field(ge=1)]  # line 1 tax family size
    filing_status: FilingStatus
    fpl_area: FplArea = "contiguous_48_and_dc"
    members: tuple[AcaMember, ...]
    # Law scenario: None = the rules' `aca.subsidy_cliff`; True/False overrides it.
    subsidy_cliff: bool | None = None


AcaStatus = Literal["credit", "no_credit", "over_cliff", "below_lower_limit", "mfs_ineligible"]


class AcaResult(Frozen):
    status: AcaStatus
    household_income: Decimal
    household_size: int
    fpl_year: int
    poverty_line: Decimal
    fpl_percent: int  # Form 8962 line 5 (401 = over the 400% limit)
    applicable_figure: Decimal  # line 7
    annual_contribution: Decimal  # line 8a
    monthly_contribution: Decimal  # line 8b
    method: Literal["annual", "monthly"]
    premium: Decimal  # column (a) total
    benchmark: Decimal  # column (b) total
    credit: Decimal  # line 24
    cliff_on: bool
    cliff_source: Literal["rules", "law_scenario"]
    credit_without_cliff: Decimal  # the credit with the 400% limit switched off
    cliff_loss: Decimal  # credit_without_cliff - credit when over the cliff, else 0
    repayment_capped: bool  # excess APTC repayment limitation in force (rules)
    members: tuple[str, ...]
    headroom: Headroom | None  # to the cliff, when it is on
    trace: list[TraceEntry]


def applicable_figure(bands: list[AcaBand], fpl_percent: int) -> Decimal:
    """Form 8962 line 7 for a whole-number line 5 percentage.

    Linear within the band holding the percentage (bands are [from, to), the last one also
    includes its upper end); above the table the last band's final percentage applies (the
    2021-2025 tables worked the same way above 400%). Rounded half up to four decimals, which
    reproduces the IRS Table 2 rows (e.g. 2025: line 5 = 353 -> 0.0733).
    """
    x = Decimal(fpl_percent) / 100
    for band in bands:
        inside = band.fpl_from <= x < band.fpl_to or (band.to_inclusive and x == band.fpl_to)
        if inside:
            span = band.fpl_to - band.fpl_from
            rise = band.final_pct - band.initial_pct
            value = band.initial_pct + rise * (x - band.fpl_from) / span
            return value.quantize(FIGURE, rounding=ROUND_HALF_UP)
    if x >= bands[-1].fpl_to:
        return bands[-1].final_pct.quantize(FIGURE, rounding=ROUND_HALF_UP)
    raise ValueError(f"no applicable-percentage band for {fpl_percent}% FPL")


def _credit(
    members: tuple[AcaMember, ...], annual_contribution: Decimal, monthly_contribution: Decimal
) -> tuple[Literal["annual", "monthly"], Decimal, Decimal, Decimal, list[TraceEntry]]:
    """Line 11 when everyone is covered all year, else lines 12-23."""
    if all(len(m.months) == 12 for m in members):
        premium = sum((m.premium for m in members), ZERO)
        benchmark = sum((m.slcsp_annual for m in members), ZERO)
        d = positive(benchmark - annual_contribution)
        credit = min(premium, d)
        entry = TraceEntry(
            step="aca_line_11",
            description="Form 8962 line 11 (annual): (e) = lesser of (a) premium and (d) = "
            "(b) benchmark SLCSP - (c) contribution, not below zero",
            lines={
                "a_premium": premium,
                "b_slcsp": benchmark,
                "c_contribution": annual_contribution,
                "d_benchmark_less_contribution": d,
                "e_credit": credit,
            },
        )
        return "annual", premium, benchmark, credit, [entry]
    premium = benchmark = credit = ZERO
    lines: dict[str, Decimal] = {}
    for month in range(1, 13):
        covered = [m for m in members if month in m.months]
        if not covered:
            continue
        a = sum((cents(m.premium / 12) for m in covered), ZERO)
        b = sum((cents(m.slcsp_annual / 12) for m in covered), ZERO)
        e = min(a, positive(b - monthly_contribution))
        premium += a
        benchmark += b
        credit += e
        lines[f"month_{month:02d}_credit"] = e
    entry = TraceEntry(
        step="aca_lines_12_23",
        description="Form 8962 lines 12-23 (monthly, coverage changed in the year): each month "
        "(e) = lesser of (a) and (b) - line 8b; annual premiums / 12 per person-month",
        lines={
            **lines,
            "monthly_contribution_8b": monthly_contribution,
            "a_premium_total": premium,
            "b_slcsp_total": benchmark,
            "credit_line_24": credit,
        },
    )
    return "monthly", premium, benchmark, credit, [entry]


def premium_tax_credit(inp: AcaInput, rules: TaxRules, margin: Decimal = ZERO) -> AcaResult:
    """The year's premium tax credit for the coverage family in `inp.members`. Pure."""
    if rules.tax_year != inp.tax_year:
        raise ValueError(f"rules are for {rules.tax_year}, the ACA input for {inp.tax_year}")
    if not inp.members:
        raise ValueError("no one in the coverage family")
    check_runnable(rules, [Feature.ACA])
    aca = rules.aca
    bands = aca.applicable_percentage.value
    lower, upper = aca.lower_limit_fpl.value, aca.upper_limit_fpl.value
    rules_cliff, capped = aca.subsidy_cliff.value, aca.excess_aptc_repayment_capped.value
    assert bands is not None and lower is not None and upper is not None
    assert rules_cliff is not None and capped is not None
    cliff_on = rules_cliff if inp.subsidy_cliff is None else inp.subsidy_cliff
    source: Literal["rules", "law_scenario"] = (
        "rules" if inp.subsidy_cliff is None else "law_scenario"
    )
    guidelines = aca.poverty_guidelines_used
    fpl = poverty_line(
        guidelines,
        inp.fpl_area,
        inp.household_size,
        rules.tax_year,
        "aca.poverty_guidelines_used",
    )
    income = whole_dollars(inp.household_income)
    ratio = income / fpl
    true_percent = max(int((ratio * 100).to_integral_value(rounding=ROUND_DOWN)), 0)
    over_cliff = ratio > upper
    fpl_percent = 401 if (cliff_on and over_cliff) else true_percent

    # The credit formula on the true percentage; the cliff and the other limits are applied below,
    # so the same numbers give the credit the cliff takes away.
    figure = applicable_figure(bands, true_percent)
    line_8a = whole_dollars(income * figure)
    line_8b = whole_dollars(line_8a / 12)
    method, premium, benchmark, raw_credit, credit_trace = _credit(inp.members, line_8a, line_8b)
    status: AcaStatus
    if inp.filing_status is FilingStatus.MFS:
        status = "mfs_ineligible"
    elif ratio < lower:
        status = "below_lower_limit"
    elif cliff_on and over_cliff:
        status = "over_cliff"
    else:
        status = "credit" if raw_credit > 0 else "no_credit"
    eligible_without_cliff = status not in ("mfs_ineligible", "below_lower_limit")
    credit_without_cliff = raw_credit if eligible_without_cliff else ZERO
    credit = raw_credit if status in ("credit", "no_credit") else ZERO
    cliff_loss = credit_without_cliff - credit if status == "over_cliff" else ZERO

    room = None
    if cliff_on:
        room = headroom(
            "aca",
            f"ACA {upper * 100:.0f}% FPL subsidy cliff",
            income,
            whole_dollars(upper * fpl),
            margin,
            inp.tax_year,
        )
    descriptions = {
        "credit": "Premium tax credit allowed",
        "no_credit": "Eligible, but the expected contribution covers the benchmark premium",
        "over_cliff": f"Household income is over {upper * 100:.0f}% FPL: no credit (cliff on, "
        f"from {source})",
        "below_lower_limit": f"Household income is under {lower * 100:.0f}% FPL: no credit "
        "(the Marketplace-estimate and lawfully-present exceptions are not modelled)",
        "mfs_ineligible": "Married filing separately: no credit (26 CFR 1.36B-2(b)(2))",
    }
    trace = [
        TraceEntry(
            step="aca_household_income",
            description="Form 8962 lines 1-5: household income as a % of the poverty line of "
            f"the year before coverage ({guidelines.guideline_year} guidelines, "
            f"{inp.fpl_area}); decimals dropped, over {upper * 100:.0f}% entered as 401 while "
            "the cliff is on",
            rules={
                "aca.poverty_guidelines_used.guideline_year": str(guidelines.guideline_year),
                "aca.lower_limit_fpl": show(lower),
                "aca.upper_limit_fpl": show(upper),
                "aca.subsidy_cliff": show(rules_cliff),
                **({"law_scenario.aca_subsidy_cliff": show(cliff_on)} if source != "rules" else {}),
            },
            lines={
                "1_tax_family_size": Decimal(inp.household_size),
                "3_household_income": income,
                "4_poverty_line": fpl,
                "5_fpl_percent": Decimal(fpl_percent),
            },
        ),
        TraceEntry(
            step="aca_contribution",
            description="Form 8962 line 7: applicable figure, linear within its band of the "
            "applicable-percentage table, 4 decimals; line 8a = line 3 x line 7 (whole "
            "dollars); line 8b = 8a / 12",
            rules={"aca.applicable_percentage": show([b.model_dump(mode="json") for b in bands])},
            lines={
                "fpl_percent_used": Decimal(true_percent),
                "7_applicable_figure": figure,
                "8a_annual_contribution": line_8a,
                "8b_monthly_contribution": line_8b,
            },
        ),
        *credit_trace,
        TraceEntry(
            step="aca_result",
            description=descriptions[status]
            + ("; lost subsidy = the credit without the cliff" if cliff_loss else "")
            + f"; excess APTC repayment {'capped' if capped else 'not capped'} (rules)",
            rules={"aca.excess_aptc_repayment_capped": show(capped)},
            lines={
                "credit": credit,
                "credit_without_cliff": credit_without_cliff,
                "cliff_loss": cliff_loss,
                **(
                    {"headroom_to_cliff": room.headroom}
                    if room is not None and room.headroom is not None
                    else {}
                ),
            },
        ),
    ]
    return AcaResult(
        status=status,
        household_income=income,
        household_size=inp.household_size,
        fpl_year=guidelines.guideline_year,
        poverty_line=fpl,
        fpl_percent=fpl_percent,
        applicable_figure=figure,
        annual_contribution=line_8a,
        monthly_contribution=line_8b,
        method=method,
        premium=premium,
        benchmark=benchmark,
        credit=credit,
        cliff_on=cliff_on,
        cliff_source=source,
        credit_without_cliff=credit_without_cliff,
        cliff_loss=cliff_loss,
        repayment_capped=capped,
        members=tuple(m.owner for m in inp.members),
        headroom=room,
        trace=trace,
    )
