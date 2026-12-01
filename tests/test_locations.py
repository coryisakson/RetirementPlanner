"""Step 9b location profiles: seeds, golden hand calculations and null-value blocking.

Golden cases are worked by hand in the comments, from the cited statute or official table (the
same sources as the seed YAML, see rules/locations/PROVENANCE.md).
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from planner_engine.locations import load_location_dir
from planner_engine.locations.models import INCOME_TYPES, IncomeType, LocationProfile
from planner_engine.locations.tax import (
    IncomeByType,
    LocalYearInput,
    LocalYearResult,
    PersonFacts,
    local_year,
    tariff,
)
from planner_engine.rules.requirements import RulesBlockedError, iter_leaves

D = Decimal
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
MCCALL, SULMONA, STUTTGART = SEEDS["us-id-mccall"], SEEDS["it-sulmona"], SEEDS["de-stuttgart"]
EUR = D("1.0957")  # ECB reference rate 2026-11-27, USD per EUR
ZERO, ONE = D(0), D(1)


def income(**gross: Decimal | int) -> IncomeByType:
    """Gross by type; US-taxable equal to gross unless `<type>_taxable` is given."""
    g: dict[IncomeType, Decimal] = {t: D(0) for t in INCOME_TYPES}
    us = dict(g)
    for k, v in gross.items():
        if k.endswith("_taxable"):
            continue
        g[k] = us[k] = D(v)  # type: ignore[index]
    for k, v in gross.items():
        if k.endswith("_taxable"):
            us[k.removesuffix("_taxable")] = D(v)  # type: ignore[index]
    return IncomeByType(gross=g, us_taxable=us)


def run(
    profile: LocationProfile,
    inc: IncomeByType,
    *,
    year: int = 2026,
    fx: Decimal = ONE,
    us_income_tax: Decimal = ZERO,
    us_total_income: Decimal = ZERO,
    fti: Decimal = ZERO,
    regime: bool = False,
    people: int = 2,
    account_value: Decimal = ZERO,
    ss_start: int | None = None,
    age: int = 70,
    home_value: Decimal = ZERO,
    home_here: bool = False,
) -> LocalYearResult:
    persons = tuple(
        PersonFacts(
            owner=o,
            age=age,
            social_security=inc.gross["social_security"] / people,
            social_security_start=ss_start,
        )
        for o in ("taxpayer", "spouse")[:people]
    )
    return local_year(
        LocalYearInput(
            year=year,
            profile=profile,
            joint=people == 2,
            people=persons,
            usd_per_unit=fx,
            inflation=D("0.025"),
            start_year=2026,
            regime_active=regime,
            regime_year=1 if regime else None,
            account_value=account_value,
            home_value=home_value,
            home_here=home_here,
        ),
        inc,
        us_income_tax,
        us_total_income,
        fti,
    )


# --- seeds ---------------------------------------------------------------------------------------


def test_seeds_load_with_sources_or_todo() -> None:
    assert set(SEEDS) == {"us-id-mccall", "it-sulmona", "de-stuttgart"}
    for p in SEEDS.values():
        for path, leaf in iter_leaves(p):
            if leaf.value is None:
                assert leaf.todo and "TODO(verify)" in leaf.todo, path
            else:
                assert leaf.source and leaf.verified, path


def _nulls(p: LocationProfile) -> list[str]:
    return [path for path, leaf in iter_leaves(p) if leaf.value is None]


def test_null_values_are_the_documented_ones() -> None:
    # rules/locations/PROVENANCE.md lists these as unverified. The IRPEF table, surcharges,
    # IVAFE/IVIE, care-insurance rate and Stuttgart Grundsteuer (now Hebesatz x Messbetrag) were
    # filled with user-provided values on 2026-11-30, so they no longer appear here. Step 11:
    # Idaho has no inheritance tax (verified, empty bands); the Italian succession tax could not
    # be read on an official page, so its franchigie and rates stay null.
    assert _nulls(MCCALL) == []
    assert _nulls(STUTTGART) == ["medicaid_expansion"]
    assert _nulls(SULMONA) == [
        "medicaid_expansion",
        *(f"inheritance.exemptions[{i}].exemption" for i in range(7)),
        "inheritance.bands",
    ]


USER_FILLED = {
    "it-sulmona": [
        "local_tax.tables[0].schedule",
        "local_tax.surcharges[0].rate",
        "local_tax.surcharges[1].rate",
        "asset_taxes.financial_assets_rate",
        "asset_taxes.foreign_property_rate",
    ],
    "de-stuttgart": [
        "asset_taxes.home_multiplier",
        "health.components[2].rate",
        "health.components[2].childless_rate",
        "health.components[2].childless_from_age",
    ],
}


def test_user_provided_values_carry_provenance_and_cross_check() -> None:
    for pid, paths in USER_FILLED.items():
        leaves = dict(iter_leaves(SEEDS[pid]))
        user = [p for p, leaf in leaves.items() if getattr(leaf, "user_provided", False)]
        assert user == paths, pid
        for path in paths:
            leaf = leaves[path]
            assert leaf.source == (
                "Provided by Cory Isakson 2026-11-30 (not independently verified)"
            )
            assert leaf.verified is not None and leaf.cross_check, path
    # The two estimates an official page disagrees with keep the user's value, run, and say so.
    sul = dict(iter_leaves(SULMONA))
    for path in ("local_tax.surcharges[0].rate", "local_tax.surcharges[1].rate"):
        leaf = sul[path]
        assert leaf.estimate and leaf.todo and "TODO(verify) official source says" in leaf.todo
    assert sul["local_tax.surcharges[0].rate"].value == D("0.017")
    assert sul["local_tax.surcharges[1].rate"].value == D("0.008")


def test_profile_source_must_be_a_url_or_a_user_statement() -> None:
    data = STUTTGART.model_dump(mode="json")
    data["asset_taxes"]["home_multiplier"]["source"] = "my neighbour"
    with pytest.raises(ValueError, match="Provided by"):
        LocationProfile.model_validate(data)


# --- Idaho ---------------------------------------------------------------------------------------


def test_idaho_flat_tax_on_a_retiree_year_2025_table() -> None:
    # MFJ retirees, 2025 (table year, not projected). US taxable income (line 15) 60,000, of
    # which taxable Social Security 20,000 (Idaho Code 63-3022(l) deducts it).
    # Idaho base 60,000 - 20,000 = 40,000; married schedule 0% to 9,622, 5.3% over:
    # (40,000 - 9,622) x 0.053 = 30,378 x 0.053 = 1,610.034 -> 1,610.03.
    r = run(
        MCCALL,
        income(pretax_distributions=45000, social_security=30000, social_security_taxable=20000),
        year=2025,
        fti=D(60000),
    )
    assert r.table_status == "verified" and r.table_year == 2025
    assert r.base_local == D(40000)
    assert r.income_tax == D("1610.03")
    assert r.foreign_tax_credit == 0 and r.net_cost == D("1610.03")


def test_idaho_2026_is_projected_with_indexed_threshold() -> None:
    # No 2026 schedule published: 2025 thresholds x 1.025 (63-3024(3) indexes them).
    # 9,622 x 1.025 = 9,862.55; (40,000 - 9,862.55) x 0.053 = 1,597.28485 -> 1,597.28.
    r = run(
        MCCALL,
        income(pretax_distributions=45000, social_security=30000, social_security_taxable=20000),
        year=2026,
        fti=D(60000),
    )
    assert r.table_status == "projected"
    assert r.income_tax == D("1597.28")


def test_idaho_single_threshold_boundary() -> None:
    # Single 2025: 0% up to 4,811; base 4,811 -> 0; 4,812 -> 0.053.
    for base, tax in ((4810, D(0)), (4811, D(0)), (4812, D("0.05"))):
        r = run(MCCALL, income(), year=2025, fti=D(base), people=1)
        assert r.income_tax == tax, base


# --- Germany -------------------------------------------------------------------------------------


def test_german_tariff_section_32a_2026() -> None:
    # Section 32a(1) EStG for VZ 2026 (zvE x, euro; tax rounded down):
    # x = 15,000 (zone 2): y = 2,652/10,000 = 0.2652; (914.51 y + 1,400) y = 435.598 -> 435.
    # x = 50,000 (zone 3): z = 3.2201; (173.10 z + 2,397) z + 1,034.87 = 10,548.33 -> 10,548.
    # x = 100,000 (zone 4): 0.42 x - 11,135.63 = 30,864.37 -> 30,864.
    # x = 300,000 (zone 5): 0.45 x - 19,470.38 = 115,529.62 -> 115,529.
    table = STUTTGART.local_tax.tables[0]  # type: ignore[union-attr]
    for x, tax in ((15000, 435), (50000, 10548), (100000, 30864), (300000, 115529)):
        got, _ = tariff(table, D(x), False, D(1), STUTTGART, "t", 2026)
        assert got == tax, x
    # Grundfreibetrag boundary: 12,348 -> 0; 12,349 -> (914.51 x 0.0001 + 1,400) x 0.0001 = 0.14
    # rounded down -> 0; 12,400 -> y = 0.0052: (4.755 + 1,400) x 0.0052 = 7.30 -> 7.
    for x, tax in ((12348, 0), (12349, 0), (12400, 7)):
        assert tariff(table, D(x), False, D(1), STUTTGART, "t", 2026)[0] == tax
    # Splitting (32a(5)): joint 100,000 = 2 x tax(50,000) = 21,096.
    assert tariff(table, D(100000), True, D(1), STUTTGART, "t", 2026)[0] == 21096


def test_germany_household_year() -> None:
    # Couple in Stuttgart, 2026, FX 1 for readable numbers: 401(k) 100,000 on the tariff,
    # US Social Security 20,000 starting 2026 (Besteuerungsanteil 84%: 16,800), interest 10,000.
    # Base 116,800 -> splitting: half 58,400, z = 4.0601,
    #   (173.10 z + 2,397) z + 1,034.87 = 13,620.38 -> 13,620; x2 = 27,240.
    # Soli: 27,240 <= Freigrenze 40,700 -> 0.
    # Abgeltungsteuer: (10,000 - 2,000) x 25% = 2,000; Soli on it 5.5% = 110.
    # Health used to be blocked by the null care-insurance rate; with the user-provided 3.6% it
    # runs (see test_care_insurance_rate_with_and_without_children for the health figure).
    inc = income(pretax_distributions=100000, social_security=20000, interest_dividends=10000)
    r = run(STUTTGART, inc, ss_start=2026)
    assert r.base_local == D(116800)
    assert r.schedule_tax_local == D(27240)
    assert r.surcharges_local == {"soli": D(0), "soli_capital": D("110.00")}
    assert r.flat_tax_local == {"capital": D("2000.00")}
    assert r.income_tax_local == D("29350.00")  # 27,240 + 2,000 + 110


def test_old_profile_copy_with_null_care_rate_still_blocks() -> None:
    # A plan saved before the values were loaded keeps its null; remaining nulls still block.
    data = STUTTGART.model_dump(mode="json")
    data["health"]["components"][2]["rate"] = {"value": None, "todo": "TODO(verify) care rate"}
    old = LocationProfile.model_validate(data)
    with pytest.raises(RulesBlockedError, match=r"de-stuttgart\.health\.components\[2\]\.rate"):
        run(old, income(pretax_distributions=100000))


def _childless(p: LocationProfile) -> LocationProfile:
    return p.model_copy(update={"health": p.health.model_copy(update={"childless": True})})


def test_care_insurance_rate_with_and_without_children() -> None:
    # Couple, FX 1. Counted income: 401(k) 100,000 + Social Security 20,000 + interest 10,000
    # = 130,000; half per person 65,000 (below the Beitragsbemessungsgrenze 69,750).
    # With children: 14.6% + 3.13% + 3.6% = 21.33%: 65,000 x 0.2133 = 13,864.50 per person,
    #   x 2 = 27,729.00.
    # Childless (both 70, >= 23): 14.6% + 3.13% + 4.2% = 21.93%: 65,000 x 0.2193 = 14,254.50,
    #   x 2 = 28,509.00. The difference is 0.6% x 130,000 = 780.00.
    inc = income(pretax_distributions=100000, social_security=20000, interest_dividends=10000)
    assert run(STUTTGART, inc, ss_start=2026).health_cost_local == D("27729.00")
    assert run(_childless(STUTTGART), inc, ss_start=2026).health_cost_local == D("28509.00")
    # Age threshold (section 55(3) SGB XI: from 23): a childless person aged 22 pays 3.6%.
    one = income(wages=40000)  # single person, 40,000 counted
    # 40,000 x 0.2133 = 8,532.00; x 0.2193 = 8,772.00.
    assert run(_childless(STUTTGART), one, people=1, age=22).health_cost_local == D("8532.00")
    assert run(_childless(STUTTGART), one, people=1, age=23).health_cost_local == D("8772.00")
    assert run(STUTTGART, one, people=1, age=23).health_cost_local == D("8532.00")


def _messbetrag(p: LocationProfile, amount: Decimal | None) -> LocationProfile:
    at = p.asset_taxes.model_copy(update={"home_base_amount": amount})
    return p.model_copy(update={"asset_taxes": at})


def test_stuttgart_grundsteuer_is_messbetrag_times_hebesatz() -> None:
    # Grundsteuermessbetrag 312.50 EUR (from the Messbescheid) x Hebesatz 160%:
    # 312.50 x 1.60 = 500.00 EUR; at 1.0957 USD/EUR = 547.85 USD. The home value does not
    # enter the formula (only that the home exists and is here).
    p = _messbetrag(STUTTGART, D("312.50"))
    for value in (D(400000), D(900000)):
        r = run(p, income(), fx=EUR, home_value=value, home_here=True)
        assert r.asset_taxes == {"home_property": D("547.85")}
        assert r.unknown == []
    step = next(t for t in r.trace if t.step == "home_property")
    assert step.lines["property_tax_local"] == D("500.00")


def test_blank_messbetrag_is_flagged_not_zero_filled() -> None:
    r = run(STUTTGART, income(), fx=EUR, home_value=D(500000), home_here=True)
    assert "home_property" not in r.asset_taxes  # not counted as a zero tax
    assert len(r.unknown) == 1 and "Grundsteuermessbetrag" in r.unknown[0]
    assert any(t.step == "home_property_unknown" for t in r.trace)
    # No home in Stuttgart: nothing to flag.
    assert run(STUTTGART, income(), fx=EUR, home_value=D(500000)).unknown == []


def test_a_home_tax_is_a_rate_or_a_multiplier_not_both() -> None:
    data = STUTTGART.model_dump(mode="json")
    data["asset_taxes"]["home_property_rate"] = data["asset_taxes"]["home_multiplier"] | {
        "value": "0.01"
    }
    with pytest.raises(ValueError, match="not both"):
        LocationProfile.model_validate(data)


def _with_care_rate(p: LocationProfile, rate: Decimal) -> LocationProfile:
    data = p.model_dump(mode="json")
    data["health"]["components"][2]["rate"] = {
        "value": str(rate),
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    return LocationProfile.model_validate(data)


# --- Italy ---------------------------------------------------------------------------------------


def test_italy_seven_percent_regime_year_with_foreign_tax_credit() -> None:
    # Couple in Sulmona, regime year 1, 2026. US figures: 401(k) 80,000, Social Security 40,000
    # (85% = 34,000 taxable for US). FX 1.0957 USD/EUR.
    # Local (EUR): 80,000 / 1.0957 = 73,012.686 -> 73,012.69; 40,000 / 1.0957 = 36,506.34;
    # covered 109,519.03. Regime tax 7%: 7,666.3321 -> 7,666.33 EUR; x 1.0957 = 8,399.9978
    # -> 8,400.00 USD.
    # No progressive base, so the (null) IRPEF table and surcharges are not needed.
    # Credit (simplified): all income is creditable (art. 18 + saving clause + art. 23):
    #   creditable US income 80,000 + 34,000 = 114,000 of total income 114,000.
    #   US income tax 12,000: limit 12,000 x 114,000 / 114,000 = 12,000 -> credit 8,400.00.
    #   US income tax 6,000: limit 6,000 -> credit 6,000.00 (limit binds).
    # Asset taxes waived by the regime, so the null IVAFE rate does not block.
    # Health: SSN voluntary registration 2,000 EUR x 2 = 4,000 EUR = 4,382.80 USD.
    inc = income(pretax_distributions=80000, social_security=40000, social_security_taxable=34000)
    r = run(
        SULMONA,
        inc,
        fx=EUR,
        us_income_tax=D(12000),
        us_total_income=D(114000),
        regime=True,
        account_value=D(1000000),
    )
    assert r.income_local["pretax_distributions"] == D("73012.69")
    assert r.regime_tax_local == D("7666.33")
    assert r.income_tax == D("8400.00")
    assert r.foreign_tax_credit == D("8400.00")
    assert r.asset_tax == 0
    assert r.health_cost == D("4382.80")
    assert r.net_cost == D("4382.80")  # 8,400 + 0 + 4,382.80 - 8,400
    low = run(SULMONA, inc, fx=EUR, us_income_tax=D(6000), us_total_income=D(114000), regime=True)
    assert low.foreign_tax_credit == D("6000.00")


def test_italy_retiree_year_irpef_with_surcharges_golden() -> None:
    # Hand calculation (values provided by Cory Isakson 2026-11-30, see PROVENANCE.md).
    # Single retiree in Sulmona, 2026, no 7% regime, FX 1 for readable numbers:
    # 401(k) 40,000 + US Social Security 20,000 on the tariff -> base 60,000.
    # IRPEF: 28,000 x 23% = 6,440; (50,000 - 28,000) x 33% = 7,260; (60,000 - 50,000) x 43%
    #   = 4,300; total 18,000.
    # Addizionale regionale (estimate 1.7%): 60,000 x 0.017 = 1,020.
    # Addizionale comunale (estimate 0.8%): 60,000 x 0.008 = 480.
    # Interest 5,000 at the 26% substitute tax: 1,300.
    # Income tax 18,000 + 1,020 + 480 + 1,300 = 20,800.
    # IVAFE 0.2% x accounts 500,000 = 1,000; IVIE 1.06% x US home 300,000 = 3,180.
    # Health: SSN 2,000 (start year, not yet indexed). Net cost 20,800 + 4,180 + 2,000 = 26,980.
    inc = income(pretax_distributions=40000, social_security=20000, interest_dividends=5000)
    r = run(SULMONA, inc, people=1, account_value=D(500000), home_value=D(300000), home_here=False)
    assert r.table_status == "verified" and r.base_local == D(60000)
    assert r.schedule_tax_local == D(18000)
    assert r.surcharges_local == {
        "addizionale_regionale": D("1020.00"),
        "addizionale_comunale": D("480.00"),
    }
    assert r.flat_tax_local == {"capital": D("1300.00")}
    assert r.income_tax_local == D("20800.00")
    assert r.asset_taxes == {"financial_assets": D("1000.00"), "foreign_property": D("3180.00")}
    assert r.health_cost == D("2000.00")
    assert r.net_cost == D("26980.00")
    # Bracket boundaries: 28,000 -> 6,440; 28,001 -> 6,440.33; 50,000 -> 13,700; 50,001
    # -> 13,700.43.
    table = SULMONA.local_tax.tables[0]  # type: ignore[union-attr]
    for x, tax in ((28000, "6440"), (28001, "6440.33"), (50000, "13700"), (50001, "13700.43")):
        assert tariff(table, D(x), False, ONE, SULMONA, "t", 2026)[0] == D(tax), x
    # Couple: IRPEF is individual, so a joint base of 120,000 is two halves of 60,000:
    # 2 x 18,000 = 36,000; surcharges on the whole base: 120,000 x 2.5% = 3,000.
    two = run(SULMONA, income(pretax_distributions=80000, social_security=40000))
    assert two.schedule_tax_local == D(36000)
    assert sum(two.surcharges_local.values(), ZERO) == D("3000.00")


# --- properties ----------------------------------------------------------------------------------

amounts = st.integers(min_value=0, max_value=2_000_000).map(D)


@settings(max_examples=60, deadline=None)
@given(
    pre=amounts,
    ss=amounts,
    cap=amounts,
    fti=amounts,
    joint=st.booleans(),
)
def test_local_tax_is_never_negative(
    pre: Decimal, ss: Decimal, cap: Decimal, fti: Decimal, joint: bool
) -> None:
    inc = income(pretax_distributions=pre, social_security=ss, capital_gains=cap)
    people = 2 if joint else 1
    for r in (
        run(MCCALL, inc, fti=fti, people=people),
        run(_with_care_rate(STUTTGART, D(0)), inc, fx=EUR, people=people, ss_start=2030),
        run(SULMONA, inc, fx=EUR, regime=True, people=people, us_income_tax=fti),
    ):
        assert r.income_tax >= 0
        assert r.foreign_tax_credit >= 0
        assert r.foreign_tax_credit <= r.income_tax
        assert r.asset_tax >= 0 and r.health_cost >= 0
