"""Cliff golden tests (hand-worked), boundary tests (threshold - $1, =, + $1) and MAGI add-backs.

Rule values (rules/2026.yaml):
- ACA 2026 coverage uses the 2025 poverty guidelines (48 states): 1 person $15,650, 2 $21,150,
  3 $26,650, 4 $32,150. Applicable percentages (Rev. Proc. 2025-25 sec. 3.01): up to 133% 2.10%;
  133-150% 3.14-4.19%; 150-200% 4.19-6.60%; 200-250% 6.60-8.44%; 250-300% 8.44-9.96%;
  300-400% 9.96%. Cliff on at 400%.
- Medicaid 2026 uses the 2026 guidelines: 1 person $15,960, 2 $21,640, 4 $33,000; adult group
  133% + 5% disregard = 138%.
- IRMAA 2026 (CMS): individual tiers > $109,000 / 137,000 / 171,000 / 205,000, >= $500,000;
  joint > $218,000 / 274,000 / 342,000 / 410,000, >= $750,000. Part B add-ons $81.20, 202.90,
  324.60, 446.30, 487.00; Part D $14.50, 37.50, 60.40, 83.30, 91.00.

Form 8962 method (2025 instructions): line 5 = income / FPL x 100 with the decimals dropped;
line 7 = linear interpolation in the band, 4 decimals; line 8a = income x line 7 to the whole
dollar; line 8b = 8a / 12 to the whole dollar; credit = lesser of premium and SLCSP - 8a.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.cliffs import (
    AcaInput,
    AcaMember,
    IrmaaInput,
    IrmaaPersonInput,
    MagiInputs,
    MedicaidInput,
    MedicaidPerson,
    aca_magi,
    applicable_figure,
    irmaa_headroom,
    irmaa_magi,
    irmaa_surcharges,
    magi_inputs,
    medicaid_eligibility,
    medicaid_magi,
    premium_tax_credit,
)
from planner_engine.cliffs.aca import AcaResult
from planner_engine.cliffs.irmaa import IrmaaResult
from planner_engine.cliffs.medicaid import MedicaidResult
from planner_engine.rules import FilingStatus, RulesBlockedError, TaxRules, load_rules_file
from planner_engine.rules.models import AcaBand, Leaf
from planner_engine.tax import Person, TaxInput, compute_federal_tax

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
S = FilingStatus


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def _aca(
    rules: TaxRules,
    magi: int,
    size: int,
    members: tuple[AcaMember, ...],
    status: FilingStatus = S.MFJ,
    cliff: bool | None = None,
) -> AcaResult:
    return premium_tax_credit(
        AcaInput(
            tax_year=2026,
            household_income=D(magi),
            household_size=size,
            filing_status=status,
            members=members,
            subsidy_cliff=cliff,
        ),
        rules,
    )


def _member(slcsp: int, premium: int | None = None, owner: str = "taxpayer") -> AcaMember:
    return AcaMember(
        owner=owner,
        slcsp_annual=D(slcsp),
        premium_annual=D(premium) if premium is not None else None,
    )


# --- applicable figure: cited interpolation example --------------------------------------------

# The 2025 applicable-percentage table (IRC 36B(b)(3)(A)(iii), the 2021-2025 enhanced credits):
# 0% to 150%, 0-2% to 200%, 2-4% to 250%, 4-6% to 300%, 6-8.5% to 400%, 8.5% above.
BANDS_2025 = [
    AcaBand(fpl_from=D(0), fpl_to=D("1.5"), initial_pct=D(0), final_pct=D(0)),
    AcaBand(fpl_from=D("1.5"), fpl_to=D(2), initial_pct=D(0), final_pct=D("0.02")),
    AcaBand(fpl_from=D(2), fpl_to=D("2.5"), initial_pct=D("0.02"), final_pct=D("0.04")),
    AcaBand(fpl_from=D("2.5"), fpl_to=D(3), initial_pct=D("0.04"), final_pct=D("0.06")),
    AcaBand(
        fpl_from=D(3), fpl_to=D(4), initial_pct=D("0.06"), final_pct=D("0.085"), to_inclusive=True
    ),
]


@pytest.mark.parametrize(
    ("line_5", "line_7"),
    [
        # Instructions for Form 8962 (2025), Table 2 "Applicable Figure", rows as printed
        # (https://www.irs.gov/pub/irs-pdf/i8962.pdf). TIP: "If the amount on line 5 is 150 or
        # less, your applicable figure is 0.0000. If the amount on line 5 is 400 or more, your
        # applicable figure is 0.0850."
        (149, "0.0000"),
        (150, "0.0000"),
        (151, "0.0004"),
        (200, "0.0200"),
        (201, "0.0204"),
        (251, "0.0404"),
        (302, "0.0605"),
        (303, "0.0608"),  # 6% + 2.5% x 3/100 = 6.075% -> 0.0608 (half up)
        (353, "0.0733"),  # 7.325% -> 0.0733
        (355, "0.0738"),
        (357, "0.0743"),
        (399, "0.0848"),
        (400, "0.0850"),
        (450, "0.0850"),
    ],
)
def test_applicable_figure_matches_irs_table_2(line_5: int, line_7: str) -> None:
    assert applicable_figure(BANDS_2025, line_5) == D(line_7)


@pytest.mark.parametrize(
    ("line_5", "line_7"),
    [
        (100, "0.0210"),
        (132, "0.0210"),
        (133, "0.0314"),  # bands are [from, to): 133% starts the second band
        (139, "0.0351"),  # 3.14% + 1.05% x 6/17 = 3.5106% -> 0.0351
        (150, "0.0419"),
        (175, "0.0540"),  # 4.19% + 2.41% x 25/50 = 5.395% -> 0.0540 (half up)
        (200, "0.0660"),
        (283, "0.0944"),  # 8.44% + 1.52% x 33/50 = 9.4432% -> 0.0944
        (300, "0.0996"),
        (400, "0.0996"),
        (523, "0.0996"),  # above the table (cliff off): the last final percentage
    ],
)
def test_applicable_figure_2026(rules: TaxRules, line_5: int, line_7: str) -> None:
    bands = rules.aca.applicable_percentage.value
    assert bands is not None
    assert applicable_figure(bands, line_5) == D(line_7)


# --- ACA golden households -----------------------------------------------------------------------


def test_aca_golden_single_200_percent(rules: TaxRules) -> None:
    # Single, MAGI $31,300 = 2.00 x 15,650 -> line 5 = 200 -> 0.0660.
    # 8a = 31,300 x 0.0660 = 2,065.80 -> 2,066. SLCSP 7,200 - 2,066 = 5,134; premium 6,000.
    # Credit = lesser of 6,000 and 5,134 = 5,134.
    r = _aca(rules, 31300, 1, (_member(7200, 6000),), status=S.SINGLE)
    assert (r.fpl_percent, r.applicable_figure, r.annual_contribution) == (200, D("0.0660"), 2066)
    assert r.method == "annual"
    assert r.credit == 5134
    assert r.status == "credit"
    assert r.cliff_loss == 0
    assert r.headroom is not None and r.headroom.headroom == 4 * 15650 - 31300


def test_aca_golden_couple_283_percent(rules: TaxRules) -> None:
    # MFJ, 2 people, MAGI $60,000 / 21,150 = 2.8369 -> 283 -> 0.0944.
    # 8a = 60,000 x 0.0944 = 5,664. SLCSP 9,000 + 10,000 = 19,000 = premium. Credit 13,336.
    r = _aca(rules, 60000, 2, (_member(9000), _member(10000, owner="spouse")))
    assert (r.fpl_percent, r.applicable_figure, r.annual_contribution) == (283, D("0.0944"), 5664)
    assert r.benchmark == 19000
    assert r.credit == 13336


def test_aca_golden_family_of_four_premium_below_benchmark(rules: TaxRules) -> None:
    # MFJ, 4 people, MAGI $45,000 / 32,150 = 1.3997 -> 139 -> 0.0351.
    # 8a = 45,000 x 0.0351 = 1,579.50 -> 1,580 (half up). SLCSP 20,000 - 1,580 = 18,420;
    # the bronze plan bought costs 15,000, so the credit is the premium: 15,000.
    r = _aca(rules, 45000, 4, (_member(20000, 15000),))
    assert (r.fpl_percent, r.applicable_figure, r.annual_contribution) == (139, D("0.0351"), 1580)
    assert r.credit == 15000


def test_aca_golden_monthly_until_medicare(rules: TaxRules) -> None:
    # Single, on the Marketplace January-June (Medicare from July). MAGI $40,000 / 15,650 =
    # 2.5559 -> 255 -> 8.44% + 1.52% x 5/50 = 8.592% -> 0.0859. 8a = 3,436; 8b = 286.33 -> 286.
    # Monthly SLCSP 9,600 / 12 = 800, premium 9,000 / 12 = 750.
    # Each month: lesser of 750 and 800 - 286 = 514 -> 514 x 6 months = 3,084.
    member = AcaMember(
        owner="taxpayer", months=(1, 2, 3, 4, 5, 6), slcsp_annual=D(9600), premium_annual=D(9000)
    )
    r = _aca(rules, 40000, 1, (member,), status=S.SINGLE)
    assert (r.fpl_percent, r.applicable_figure) == (255, D("0.0859"))
    assert (r.annual_contribution, r.monthly_contribution) == (3436, 286)
    assert r.method == "monthly"
    assert r.premium == 4500 and r.benchmark == 4800
    assert r.credit == 3084


def test_aca_golden_contribution_exceeds_benchmark(rules: TaxRules) -> None:
    # MFJ, 2 people, MAGI $80,000 (378%) -> 0.0996: 8a = 7,968 > SLCSP 7,000 -> no credit.
    r = _aca(rules, 80000, 2, (_member(7000),))
    assert r.status == "no_credit" and r.credit == 0 and r.annual_contribution == 7968


def test_aca_below_100_percent_and_mfs(rules: TaxRules) -> None:
    r = _aca(rules, 15649, 1, (_member(7000),), status=S.SINGLE)
    assert (r.status, r.credit) == ("below_lower_limit", 0)
    r = _aca(rules, 15650, 1, (_member(7000),), status=S.SINGLE)
    assert (r.status, r.fpl_percent) == ("credit", 100)
    r = _aca(rules, 30000, 1, (_member(7000),), status=S.MFS)
    assert (r.status, r.credit) == ("mfs_ineligible", 0)


# --- ACA cliff boundaries ------------------------------------------------------------------------

CLIFF_2 = 4 * 21150  # 400% FPL, household of 2: $84,600


def test_aca_cliff_boundary_on(rules: TaxRules) -> None:
    members = (_member(24000),)
    below = _aca(rules, CLIFF_2 - 1, 2, members)
    at = _aca(rules, CLIFF_2, 2, members)
    above = _aca(rules, CLIFF_2 + 1, 2, members)
    # 84,599: line 5 = 399; 84,600: exactly 400% is not "more than 400%" -> 400; both 0.0996.
    # 8a = 8,425.94 -> 8,426 and 8,426.16 -> 8,426; credit 24,000 - 8,426 = 15,574.
    assert (below.status, below.fpl_percent, below.credit) == ("credit", 399, 15574)
    assert (at.status, at.fpl_percent, at.credit) == ("credit", 400, 15574)
    assert at.headroom is not None and at.headroom.headroom == 0 and below.headroom is not None
    assert below.headroom.headroom == 1
    # 84,601: more than 400% -> line 5 = 401, no credit; the cliff takes the whole 15,574.
    assert (above.status, above.fpl_percent, above.credit) == ("over_cliff", 401, 0)
    assert above.credit_without_cliff == 15574 and above.cliff_loss == 15574
    assert above.headroom is not None and above.headroom.over_by == 1
    assert above.headroom.headroom is None


def test_aca_cliff_off_is_continuous(rules: TaxRules) -> None:
    members = (_member(24000),)
    results = [_aca(rules, m, 2, members, cliff=False) for m in (CLIFF_2 - 1, CLIFF_2, CLIFF_2 + 1)]
    assert [r.status for r in results] == ["credit"] * 3
    assert [r.credit for r in results] == [15574] * 3
    assert all(r.cliff_loss == 0 and r.headroom is None for r in results)
    assert results[2].cliff_source == "law_scenario"
    # Far above 400%: 9.96% of $150,000 = 14,940 -> credit 9,060 (no jump anywhere).
    far = _aca(rules, 150000, 2, members, cliff=False)
    assert (far.fpl_percent, far.credit) == (709, 9060)


def test_aca_cliff_rules_value_can_be_switched_off(rules: TaxRules) -> None:
    off = rules.model_copy(
        update={
            "aca": rules.aca.model_copy(
                update={
                    "subsidy_cliff": rules.aca.subsidy_cliff.model_copy(update={"value": False})
                }
            )
        }
    )
    r = _aca(off, CLIFF_2 + 1, 2, (_member(24000),))
    assert (r.status, r.cliff_on, r.cliff_source) == ("credit", False, "rules")


def test_aca_null_rule_blocks(rules: TaxRules) -> None:
    blocked = rules.model_copy(
        update={
            "aca": rules.aca.model_copy(
                update={"upper_limit_fpl": Leaf[Decimal](value=None, todo="TODO(verify) test")}
            )
        }
    )
    with pytest.raises(RulesBlockedError, match=r"aca\.upper_limit_fpl"):
        _aca(blocked, 50000, 2, (_member(10000),))


# --- Medicaid ------------------------------------------------------------------------------------


def _medicaid(
    rules: TaxRules,
    magi: int,
    size: int,
    ages: tuple[int, ...] = (40,),
    expansion: bool = True,
    medicare: bool = False,
) -> MedicaidResult:
    owners = ("taxpayer", "spouse")
    return medicaid_eligibility(
        MedicaidInput(
            tax_year=2026,
            household_income=D(magi),
            household_size=size,
            expansion_state=expansion,
            people=tuple(
                MedicaidPerson(owner=owners[i], age=a, on_medicare=medicare)
                for i, a in enumerate(ages)
            ),
        ),
        rules,
    )


def test_medicaid_golden_idaho_couple_eligible(rules: TaxRules) -> None:
    # Idaho (expansion), couple 60 and 58, MAGI $29,000. Line = (1.33 + 0.05) x 21,640 =
    # 29,863.20. 29,000 <= 29,863.20: both eligible; headroom to the last whole dollar 863.
    r = _medicaid(rules, 29000, 2, ages=(60, 58))
    assert r.income_limit == D("29863.20")
    assert r.eligible == ("taxpayer", "spouse")
    assert r.headroom is not None and r.headroom.headroom == 863
    assert r.fpl_percent == D("134.01")


def test_medicaid_golden_single_over_income_and_non_expansion(rules: TaxRules) -> None:
    # Single, 62, MAGI $22,500. Line = 1.38 x 15,960 = 22,024.80 -> over income.
    r = _medicaid(rules, 22500, 1, ages=(62,))
    assert r.income_limit == D("22024.80")
    assert [p.status for p in r.people] == ["over_income"]
    assert r.headroom is not None and r.headroom.over_by == 476
    # Same income, $20,000, in a state without the adult group: not eligible however low.
    r = _medicaid(rules, 20000, 1, ages=(62,), expansion=False)
    assert [p.status for p in r.people] == ["no_adult_group"]
    assert r.headroom is None


def test_medicaid_age_and_medicare(rules: TaxRules) -> None:
    r = _medicaid(rules, 10000, 2, ages=(18, 65))
    assert [p.status for p in r.people] == ["not_adult_age", "not_adult_age"]
    r = _medicaid(rules, 10000, 1, ages=(64,), medicare=True)
    assert [p.status for p in r.people] == ["on_medicare"]
    r = _medicaid(rules, 10000, 2, ages=(19, 64))
    assert r.eligible == ("taxpayer", "spouse")


@pytest.mark.parametrize(("magi", "eligible"), [(45539, True), (45540, True), (45541, False)])
def test_medicaid_fpl_line_boundary(rules: TaxRules, magi: int, eligible: bool) -> None:
    # Household of 4: 1.38 x 33,000 = 45,540 exactly ("at or below").
    r = _medicaid(rules, magi, 4)
    assert r.income_limit == 45540
    assert (r.people[0].status == "eligible") is eligible
    assert r.headroom is not None
    if eligible:
        assert r.headroom.headroom == 45540 - magi
    else:
        assert r.headroom.over_by == 1


# --- IRMAA ---------------------------------------------------------------------------------------


def _irmaa(
    rules: TaxRules,
    magi: int | None,
    status: FilingStatus,
    people: tuple[IrmaaPersonInput, ...],
    mfs_lived: bool = False,
) -> IrmaaResult:
    return irmaa_surcharges(
        IrmaaInput(
            premium_year=2026,
            filing_status=status,
            mfs_lived_with_spouse=mfs_lived,
            lookback_year=2024,
            lookback_magi=D(magi) if magi is not None else None,
            magi_source="prior_input" if magi is not None else "missing",
            people=people,
        ),
        rules,
    )


ONE = (IrmaaPersonInput(owner="taxpayer", months=12),)
TWO = (*ONE, IrmaaPersonInput(owner="spouse", months=12))


def test_irmaa_golden_single_tier_1(rules: TaxRules) -> None:
    # 2024 MAGI $120,000 > 109,000 -> tier 1: (81.20 + 14.50) x 12 = 1,148.40.
    r = _irmaa(rules, 120000, S.SINGLE, ONE)
    assert (r.tier, r.table) == (1, "individual")
    assert r.people[0].monthly_surcharge == D("95.70")
    assert r.total_surcharge == D("1148.40")
    assert r.people[0].part_b_standard_annual == D("2434.80")  # 202.90 x 12


def test_irmaa_golden_couple_tier_2(rules: TaxRules) -> None:
    # MFJ, both on Medicare, MAGI $300,000 (> 274,000, <= 342,000) -> tier 2 each:
    # (202.90 + 37.50) x 12 x 2 = 5,769.60.
    r = _irmaa(rules, 300000, S.MFJ, TWO)
    assert (r.tier, r.table) == (2, "joint")
    assert r.total_surcharge == D("5769.60")


def test_irmaa_golden_top_tier_part_year_no_part_d(rules: TaxRules) -> None:
    # MFJ, MAGI $800,000 (>= 750,000) -> top tier. Taxpayer on Medicare 6 months with Part D:
    # (487 + 91) x 6 = 3,468; spouse 12 months without Part D: 487 x 12 = 5,844. Total 9,312.
    people = (
        IrmaaPersonInput(owner="taxpayer", months=6),
        IrmaaPersonInput(owner="spouse", months=12, part_d=False),
    )
    r = _irmaa(rules, 800000, S.MFJ, people)
    assert r.tier == 5
    assert [p.annual_surcharge for p in r.people] == [D(3468), D(5844)]
    assert r.total_surcharge == D(9312)


def test_irmaa_missing_lookback_assumes_no_surcharge(rules: TaxRules) -> None:
    r = _irmaa(rules, None, S.SINGLE, ONE)
    assert (r.tier, r.total_surcharge, r.magi_source) == (0, 0, "missing")
    assert "NOT ENTERED" in r.trace[0].description


def test_irmaa_lookback_year_must_match_rules(rules: TaxRules) -> None:
    with pytest.raises(ValueError, match="uses the MAGI of 2024"):
        irmaa_surcharges(
            IrmaaInput(
                premium_year=2026,
                filing_status=S.SINGLE,
                lookback_year=2025,
                lookback_magi=D(0),
                magi_source="prior_input",
                people=ONE,
            ),
            rules,
        )


# Every tier edge: (table, filing status, edge, inclusive, tier below, tier at/above edge)
EDGES = [
    ("individual", S.SINGLE, 109000, False, 0, 1),
    ("individual", S.SINGLE, 137000, False, 1, 2),
    ("individual", S.SINGLE, 171000, False, 2, 3),
    ("individual", S.SINGLE, 205000, False, 3, 4),
    ("individual", S.SINGLE, 500000, True, 4, 5),
    ("joint", S.MFJ, 218000, False, 0, 1),
    ("joint", S.MFJ, 274000, False, 1, 2),
    ("joint", S.MFJ, 342000, False, 2, 3),
    ("joint", S.MFJ, 410000, False, 3, 4),
    ("joint", S.MFJ, 750000, True, 4, 5),
    ("mfs_lived_with_spouse", S.MFS, 109000, False, 0, 1),
    ("mfs_lived_with_spouse", S.MFS, 391000, True, 1, 2),
]


@pytest.mark.parametrize(("table", "status", "edge", "inclusive", "lo", "hi"), EDGES)
def test_irmaa_tier_edges(
    rules: TaxRules,
    table: str,
    status: FilingStatus,
    edge: int,
    inclusive: bool,
    lo: int,
    hi: int,
) -> None:
    mfs = status is S.MFS
    tiers = [_irmaa(rules, edge + d, status, ONE, mfs_lived=mfs).tier for d in (-1, 0, 1)]
    assert _irmaa(rules, edge, status, ONE, mfs_lived=mfs).table == table
    # "> X" tiers: X itself stays in the lower tier; ">= X" tiers: X is in the higher tier.
    assert tiers == ([lo, hi, hi] if inclusive else [lo, lo, hi])
    # Headroom of this year's MAGI against the same tiers: 0 at the last MAGI of the lower tier.
    last_lower = edge - 1 if inclusive else edge
    room = irmaa_headroom(rules, status, D(last_lower), D(0), mfs_lived_with_spouse=mfs)
    assert room.headroom == 0 and room.threshold == last_lower
    room = irmaa_headroom(rules, status, D(last_lower + 1), D(0), mfs_lived_with_spouse=mfs)
    assert room.threshold != last_lower  # now measured to the next tier up (or none at the top)


def test_irmaa_top_tier_has_no_threshold(rules: TaxRules) -> None:
    room = irmaa_headroom(rules, S.SINGLE, D(900000), D(1000))
    assert room.threshold is None and room.headroom is None and not room.near


def test_irmaa_near_margin(rules: TaxRules) -> None:
    assert irmaa_headroom(rules, S.MFJ, D(213000), D(5000)).near
    assert not irmaa_headroom(rules, S.MFJ, D(212999), D(5000)).near


# --- MAGI definitions ----------------------------------------------------------------------------


def test_magi_definitions_by_hand() -> None:
    m = MagiInputs(
        agi=D(50000),
        tax_exempt_interest=D(1000),
        foreign_exclusion=D(20000),
        housing_deduction=D(3000),
        social_security_benefits=D(24000),
        taxable_social_security=D(9000),
    )
    assert aca_magi(m).amount == 50000 + 1000 + 20000 + 3000 + 15000
    assert medicaid_magi(m).amount == aca_magi(m).amount
    assert irmaa_magi(m).amount == 50000 + 1000 + 20000


def test_magi_add_backs_raise_aca_magi(rules: TaxRules) -> None:
    """FEIE-excluded wages and untaxed Social Security are out of AGI but in the ACA MAGI."""
    base = TaxInput(
        filing_status=S.MFJ,
        taxpayer=Person(age=62),
        spouse=Person(age=62),
        wages=D(60000),
        tax_exempt_interest=D(500),
    )
    plain = compute_federal_tax(base, rules)
    feie_input = base.model_copy(update={"foreign_earned_income_exclusion": D(40000)})
    feie = compute_federal_tax(feie_input, rules)
    ss_input = base.model_copy(update={"social_security_benefits": D(20000)})
    ss = compute_federal_tax(ss_input, rules)

    m_plain = magi_inputs(base, plain)
    m_feie = magi_inputs(feie_input, feie)
    m_ss = magi_inputs(ss_input, ss)
    # The exclusion lowers AGI by 40,000 but the ACA MAGI adds it back: same MAGI as no FEIE.
    assert feie.agi == plain.agi - 40000
    assert aca_magi(m_feie).amount == aca_magi(m_plain).amount == 60500
    assert irmaa_magi(m_feie).amount == 60500  # 20 CFR 418.1010(b)(6)(iii)
    # Social Security (Pub. 915): provisional income 60,000 + 500 tax-exempt + 10,000 (half the
    # benefits) = 70,500, over the $44,000 adjusted base: taxable = lesser of 85% x 20,000 =
    # 17,000 and 85% x 26,500 + 6,000 = 28,525 -> 17,000. The untaxed 3,000 is added back for
    # the ACA MAGI, not for IRMAA.
    assert ss.taxable_social_security == 17000
    assert aca_magi(m_ss).amount == ss.agi + 500 + 3000
    assert aca_magi(m_ss).amount > aca_magi(m_plain).amount
    assert irmaa_magi(m_ss).amount == ss.agi + 500
