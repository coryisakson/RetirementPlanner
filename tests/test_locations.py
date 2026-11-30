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
) -> LocalYearResult:
    persons = tuple(
        PersonFacts(
            owner=o,
            age=70,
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
    # rules/locations/PROVENANCE.md lists these as unverified.
    assert _nulls(MCCALL) == ["inheritance.bands"]
    assert _nulls(STUTTGART) == [
        "medicaid_expansion",
        "asset_taxes.home_property_rate",
        "health.components[2].rate",
    ]
    assert _nulls(SULMONA) == [
        "medicaid_expansion",
        "local_tax.tables[0].schedule",
        "local_tax.surcharges[0].rate",
        "local_tax.surcharges[1].rate",
        "asset_taxes.financial_assets_rate",
        "asset_taxes.foreign_property_rate",
        "inheritance.bands",
    ]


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
    # Health needs the care-insurance rate (null): blocked, naming it.
    inc = income(pretax_distributions=100000, social_security=20000, interest_dividends=10000)
    with pytest.raises(RulesBlockedError, match=r"de-stuttgart\.health\.components\[2\]\.rate"):
        run(STUTTGART, inc, ss_start=2026)
    filled = _with_care_rate(STUTTGART, D(0))  # test fixture only: mechanics, not a tax fact
    r = run(filled, inc, ss_start=2026)
    assert r.base_local == D(116800)
    assert r.schedule_tax_local == D(27240)
    assert r.surcharges_local == {"soli": D(0), "soli_capital": D("110.00")}
    assert r.flat_tax_local == {"capital": D("2000.00")}
    assert r.income_tax_local == D("29350.00")  # 27,240 + 2,000 + 110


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


def test_italy_without_regime_is_blocked_by_the_null_irpef_table() -> None:
    inc = income(pretax_distributions=80000)
    with pytest.raises(RulesBlockedError, match=r"it-sulmona\.local_tax\.tables\[0\]\.schedule"):
        run(SULMONA, inc, fx=EUR)
    # ... but a year with no Italian income needs no table (only health).
    assert run(SULMONA, income(), fx=EUR).income_tax == 0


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
