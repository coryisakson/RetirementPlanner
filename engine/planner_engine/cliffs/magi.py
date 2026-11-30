"""Modified AGI, one definition per cliff. Each is its own function and returns its own trace.

All three start from AGI (Form 1040 line 11) and add back different kinds of untaxed income:

| Add-back                                   | ACA (PTC) | Medicaid | IRMAA |
|--------------------------------------------|-----------|----------|-------|
| Tax-exempt interest (1040 line 2a)         | yes       | yes      | yes   |
| Foreign earned income + housing exclusion  | yes       | yes      | yes   |
|   (Form 2555 line 45)                      |           |          |       |
| Foreign housing deduction (2555 line 50)   | yes       | yes      | no    |
| Untaxed Social Security (1040 6a - 6b)     | yes       | yes      | no    |

Sources:
- ACA: IRC 36B(d)(2)(B); Form 8962 instructions (2025), Worksheet 1-1 lines 1-5: AGI, "any
  tax-exempt interest from Form 1040 ... line 2a", "any amounts from Form 2555, lines 45 and 50",
  and line 6a minus 6b when 6a is more.
- Medicaid: 42 CFR 435.603(e) uses the 36B(d)(2)(B) MAGI with exceptions this engine has no
  inputs for (a lump sum counts only in the month received; education scholarships and listed
  American Indian/Alaska Native income are excluded). Medicaid also tests current *monthly*
  income (435.603(h)); the projection is annual and treats one twelfth of the year as each month.
- IRMAA: 20 CFR 418.1010(b)(6): AGI "plus ... (i) Tax-exempt interest income; (ii) Income from
  United States savings bonds used to pay higher education tuition and fees; (iii) Foreign earned
  income; (iv) Income derived from sources within Guam, American Samoa, or the Northern Mariana
  Islands; and (v) Income from sources within Puerto Rico." Items (ii), (iv) and (v) have no
  inputs in this engine (zero). Item (iii) is taken as the Form 2555 line 45 exclusion; the line
  50 housing deduction is already a deduction in AGI and is not added (judgment call, flagged in
  the trace).

Amounts are whole dollars, as entered on the return lines.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.tax.common import ZERO, Frozen, TraceEntry, positive, whole_dollars
from planner_engine.tax.federal import TaxResult
from planner_engine.tax.inputs import TaxInput


class MagiInputs(Frozen):
    """The return lines the MAGI definitions read (whole dollars)."""

    agi: Decimal  # Form 1040 line 11
    tax_exempt_interest: Decimal = ZERO  # line 2a
    foreign_exclusion: Decimal = ZERO  # Form 2555 line 45 (both spouses)
    housing_deduction: Decimal = ZERO  # Form 2555 line 50 (both spouses)
    social_security_benefits: Decimal = ZERO  # line 6a
    taxable_social_security: Decimal = ZERO  # line 6b

    @property
    def untaxed_social_security(self) -> Decimal:
        return positive(self.social_security_benefits - self.taxable_social_security)


class Magi(Frozen):
    definition: str  # "aca", "medicaid", "irmaa"
    amount: Decimal
    trace: TraceEntry


def magi_inputs(tax_input: TaxInput, tax: TaxResult) -> MagiInputs:
    """Read the MAGI lines from one year's federal tax computation."""
    w = whole_dollars
    return MagiInputs(
        agi=tax.agi,
        tax_exempt_interest=w(tax_input.tax_exempt_interest),
        foreign_exclusion=tax.foreign_exclusion,
        housing_deduction=tax.housing_deduction,
        social_security_benefits=w(tax_input.social_security_benefits),
        taxable_social_security=tax.taxable_social_security,
    )


def aca_magi(m: MagiInputs) -> Magi:
    """Household income for the premium tax credit (Form 8962 Worksheet 1-1, IRC 36B(d)(2)(B))."""
    untaxed_ss = m.untaxed_social_security
    amount = m.agi + m.tax_exempt_interest + m.foreign_exclusion + m.housing_deduction + untaxed_ss
    return Magi(
        definition="aca",
        amount=amount,
        trace=TraceEntry(
            step="magi_aca",
            description="ACA MAGI (IRC 36B(d)(2)(B), Form 8962 Worksheet 1-1): AGI + tax-exempt "
            "interest + Form 2555 lines 45 and 50 + Social Security not taxed (6a - 6b)",
            lines={
                "1_agi": m.agi,
                "2_tax_exempt_interest": m.tax_exempt_interest,
                "3_form_2555_line_45": m.foreign_exclusion,
                "3_form_2555_line_50": m.housing_deduction,
                "4_untaxed_social_security": untaxed_ss,
                "5_aca_magi": amount,
            },
        ),
    )


def medicaid_magi(m: MagiInputs) -> Magi:
    """MAGI-based income for Medicaid (42 CFR 435.603(e)): the ACA definition, annual."""
    base = aca_magi(m)
    return Magi(
        definition="medicaid",
        amount=base.amount,
        trace=TraceEntry(
            step="magi_medicaid",
            description="Medicaid MAGI (42 CFR 435.603(e)): same add-backs as the ACA MAGI. Not "
            "modelled: lump sums counted only in the month received, scholarships, AI/AN "
            "exclusions; eligibility uses current monthly income (435.603(h)), taken here as "
            "the annual amount / 12",
            lines={**base.trace.lines, "medicaid_magi": base.amount},
        ),
    )


def irmaa_magi(m: MagiInputs) -> Magi:
    """MAGI for the Medicare income-related monthly adjustment (20 CFR 418.1010(b)(6))."""
    amount = m.agi + m.tax_exempt_interest + m.foreign_exclusion
    return Magi(
        definition="irmaa",
        amount=amount,
        trace=TraceEntry(
            step="magi_irmaa",
            description="IRMAA MAGI (20 CFR 418.1010(b)(6)): AGI + tax-exempt interest + foreign "
            "earned income excluded (Form 2555 line 45). Untaxed Social Security is not added. "
            "Not modelled (no inputs): education savings-bond interest, Guam/American Samoa/"
            "CNMI and Puerto Rico income. The housing deduction (line 50) is not added back",
            lines={
                "agi": m.agi,
                "tax_exempt_interest": m.tax_exempt_interest,
                "form_2555_line_45": m.foreign_exclusion,
                "irmaa_magi": amount,
            },
        ),
    )
