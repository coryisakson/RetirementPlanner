"""Step 9b in the projection: location timeline, regimes, treaty, FX, mortgage and Schedule A."""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import MCCALL_IDAHO, sample_scenario
from planner_engine.locations import LocationProfile, load_location_dir
from planner_engine.projection import Scenario, project
from planner_engine.projection.run import regime_state
from planner_engine.rules.requirements import RulesBlockedError
from planner_engine.strategies.mortgage import MortgagePlan, amortize
from premium_off import premiums_excluded

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}

# The step 9a sample result (baseline order), recorded before step 9b changed the engine.
# Re-recorded when working-year leftover income became spent instead of deposited (was
# 403189.00 / 345200.98 / 976151.36); the 9b check itself is unchanged.
PRE_9B_LIFETIME_FEDERAL_TAX = D("384419.00")
PRE_9B_SCORE = D("330263.74")
PRE_9B_ENDING_BALANCE = D("766515.08")


def seed(pid: str, **edit: Any) -> dict[str, Any]:
    data = SEEDS[pid].model_dump(mode="json")
    data.update(edit)
    return data


def ticked(data: dict[str, Any]) -> dict[str, Any]:
    for item in data["special_regime"]["checklist"]:
        item["ticked"] = True
    return data


def care_filled(data: dict[str, Any]) -> dict[str, Any]:
    """Test fixture only: a care-insurance rate so Stuttgart runs (mechanics, not a tax fact)."""
    data["health"]["components"][2]["rate"] = {
        "value": "0",
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    return data


def scenario(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


def test_single_legacy_mccall_segment_reproduces_pre_9b_sample() -> None:
    """The PRE_9B numbers were pinned before health premiums were charged to cash (schema 26), so
    they hold with the charge excluded; with it the sample pays its ACA and Medicare premiums too
    (ending balance 0 with one shortfall year, 2065), and a plain sample and a one-segment McCall
    timeline still agree year by year.

    "Plain" is the sample with only the stub McCall copy (no tax tables). Since a location with no
    timeline is one open entry (owner's ruling, AMELIA_HOUSING), the unedited sample uses its seeded
    McCall copy from `locations` and pays Idaho tax, so it no longer matches the pre-9b numbers;
    the pinned values themselves are unchanged."""
    stub: dict[str, Any] = {"locations": [MCCALL_IDAHO]}
    one_args: dict[str, Any] = {
        **stub,
        "location_timeline": [{"location_id": "us-id-mccall", "start_year": 2026}],
    }
    with premiums_excluded():
        for r in (project(scenario(**stub), RULES), project(scenario(**one_args), RULES)):
            assert r.summary.lifetime_federal_tax == PRE_9B_LIFETIME_FEDERAL_TAX
            assert r.summary.score == PRE_9B_SCORE
            assert r.summary.ending_balance == PRE_9B_ENDING_BALANCE
            assert r.summary.lifetime_local_tax == 0
    plain = project(scenario(**stub), RULES)
    one = project(scenario(**one_args), RULES)
    assert plain.summary.lifetime_health_premiums > 0
    assert plain.summary.lifetime_federal_tax < PRE_9B_LIFETIME_FEDERAL_TAX  # savings run out
    assert one.summary.lifetime_local_tax == 0
    assert [x.federal_tax for x in one.rows] == [x.federal_tax for x in plain.rows]
    assert [x.end_total for x in one.rows] == [x.end_total for x in plain.rows]


def test_mccall_seed_adds_idaho_tax_and_grosses_up() -> None:
    args: dict[str, Any] = {
        "locations": [seed("us-id-mccall")],
        "location_timeline": [{"location_id": "us-id-mccall", "start_year": 2026}],
    }
    r = project(scenario(**args), RULES)
    s = r.summary
    assert s.lifetime_local_tax > 0
    assert s.lifetime_us_and_local_tax == s.lifetime_federal_tax + s.lifetime_local_tax
    # Idaho tax is paid from savings. With premiums charged the sample's savings run out either
    # way (ending balance 0), so the comparison is made without the premium charge (the old test).
    with premiums_excluded():
        # Untaxed baseline: only the stub McCall copy (the plain sample now has the seed's tax).
        plain = project(scenario(locations=[MCCALL_IDAHO]), RULES)
        taxed = project(scenario(**args), RULES)
    assert taxed.summary.ending_balance < plain.summary.ending_balance
    # The unedited sample (no timeline) is the same as the explicit seed entry from 2026.
    assert project(scenario(locations=args["locations"]), RULES).summary == s
    row = r.rows[0]
    assert row.location_id == "us-id-mccall" and row.currency == "USD"
    assert row.local is not None and row.local.table_status == "projected"  # 2025 table
    assert any(t.step == "local_tariff" for t in row.trace)


def test_regime_runs_ten_years_then_switches_to_normal_settings() -> None:
    sul = ticked(seed("it-sulmona"))
    s = scenario(
        locations=[seed("us-id-mccall"), sul],
        location_timeline=[
            {"location_id": "us-id-mccall", "start_year": 2026},
            {"location_id": "it-sulmona", "start_year": 2031},
        ],
        assumptions={**sample_scenario()["assumptions"], "fx": {"EUR": "1.0957"}},
    )
    prof = s.locations[1]
    assert regime_state(s, prof, 2030)[0] is False  # timeline: not there yet (2031 start)
    assert regime_state(s, prof, 2031)[:2] == (True, 1)
    assert regime_state(s, prof, 2040)[:2] == (True, 10)
    active, _, why = regime_state(s, prof, 2041)
    assert not active and "ended after 10 years (2040)" in why
    # The projection uses the regime through 2040 ...
    r = project(s.model_copy(update={"end_year": 2040}), RULES)
    rows = {x.year: x for x in r.rows}
    assert rows[2030].regime is None and rows[2030].currency == "USD"
    assert all(rows[y].regime == "Art. 24-ter TUIR 7% regime" for y in range(2031, 2041))
    assert rows[2035].currency == "EUR" and rows[2035].usd_per_unit == D("1.0957")
    assert rows[2035].asset_tax == 0  # waived under the regime
    assert rows[2031].cliffs.aca is None  # no ACA abroad
    # ... and 2041 uses the normal IRPEF settings. They were null (the run was blocked, naming
    # local_tax.tables[0]); with the user-provided brackets and surcharges it now runs.
    r41 = project(s.model_copy(update={"end_year": 2041}), RULES)
    row = {x.year: x for x in r41.rows}[2041]
    assert row.regime is None and row.local is not None
    assert row.local.schedule_tax_local > 0
    assert set(row.local.surcharges_local) == {"addizionale_regionale", "addizionale_comunale"}
    assert row.local.asset_taxes.get("financial_assets", D(0)) > 0  # IVAFE after the regime


def test_previously_blocked_stuttgart_seed_now_runs() -> None:
    # Before 2026-11-30 the null care-insurance rate blocked every Stuttgart run.
    s = scenario(
        locations=[seed("de-stuttgart")],
        location_timeline=[{"location_id": "de-stuttgart", "start_year": 2026}],
        assumptions={**sample_scenario()["assumptions"], "fx": {"EUR": "1.0957"}},
        home={"value": "600000.00", "location_id": "de-stuttgart"},
        end_year=2030,
    )
    r = project(s, RULES)
    assert all(x.local_health_cost > 0 for x in r.rows)
    # No Messbetrag entered: the Grundsteuer is flagged unknown in every year, not zero-filled.
    assert all(x.unknown_costs and "Grundsteuermessbetrag" in x.unknown_costs[0] for x in r.rows)
    data = seed("de-stuttgart")
    data["asset_taxes"]["home_base_amount"] = "312.50"
    s2 = s.model_copy(update={"locations": (LocationProfile.model_validate(data),)})
    r2 = project(s2, RULES)
    # 312.50 x 1.60 = 500.00 EUR x 1.0957 = 547.85 USD each year.
    assert all(x.local is not None for x in r2.rows)
    assert [x.local.asset_taxes["home_property"] for x in r2.rows if x.local] == [D("547.85")] * 5
    assert all(not x.unknown_costs for x in r2.rows)


def test_unticked_checklist_means_normal_settings() -> None:
    s = scenario(
        locations=[seed("it-sulmona")],
        location_timeline=[{"location_id": "it-sulmona", "start_year": 2031}],
        assumptions={**sample_scenario()["assumptions"], "fx": {"EUR": "1.0957"}},
    )
    active, _, why = regime_state(s, s.locations[0], 2031)
    assert not active and "not ticked" in why


def test_missing_fx_rate_is_a_clear_error() -> None:
    s = scenario(
        locations=[ticked(seed("it-sulmona"))],
        location_timeline=[{"location_id": "it-sulmona", "start_year": 2026}],
        assumptions={**sample_scenario()["assumptions"], "fx": {}},
    )
    with pytest.raises(ValueError, match="no exchange rate for EUR"):
        project(s, RULES)


def test_germany_treaty_keeps_social_security_out_of_us_income() -> None:
    s = scenario(
        locations=[care_filled(seed("de-stuttgart"))],
        location_timeline=[{"location_id": "de-stuttgart", "start_year": 2026}],
        assumptions={**sample_scenario()["assumptions"], "fx": {"EUR": "1.0957"}},
        end_year=2036,
    )
    r = project(s, RULES)
    row = {x.year: x for x in r.rows}[2036]
    assert row.income.social_security > 0
    assert row.income.taxable_social_security == 0  # art. 18(5) + art. 1(5)(a)
    assert row.local is not None and row.local.income_local["social_security"] > 0
    assert row.local_health_cost > 0
    assert r.summary.lifetime_foreign_tax_credit > 0


# --- mortgage ------------------------------------------------------------------------------------

LOAN = MortgagePlan(
    balance=D(200000), annual_rate=D("0.06"), monthly_payment=D("1199.10"), remaining_months=360
)


def test_amortization_matches_the_monthly_table() -> None:
    # Payment 1,199.10 = 200,000 x 0.005 / (1 - 1.005^-360) = 1,199.101 rounded.
    # Month 1: interest 200,000 x 0.005 = 1,000.00, principal 199.10 -> 199,800.90.
    # Month 2: interest 199,800.90 x 0.005 = 999.0045 -> 999.00, principal 200.10 -> 199,600.80.
    two = amortize(LOAN.model_copy(update={"remaining_months": 2}), 2026, 2026)[0]
    assert two.interest == D("1999.00")
    assert two.principal == D("200000.00")  # the 2nd payment is the last: it clears the rest
    years = amortize(LOAN, 2026, 2056)
    first = years[0]
    assert first.payments == D("14389.20")  # 12 x 1,199.10
    assert first.interest + first.principal == first.payments
    assert sum(y.principal for y in years) == D(200000)  # repaid exactly, month 360
    assert years[29].end_balance == 0 and years[29].months_paid == 12
    assert years[30].months_paid == 0


def test_accelerate_and_payoff_policies() -> None:
    fast = amortize(
        LOAN.model_copy(update={"policy": "accelerate", "extra_monthly": D(500)}), 2026, 2056
    )
    done = next(y for y in fast if y.end_balance == 0)
    assert done.year < 2055 and fast[0].extra_principal == D(6000)
    lump = amortize(
        LOAN.model_copy(
            update={"policy": "payoff", "payoff_year": 2030, "payoff_account_id": "brokerage"}
        ),
        2026,
        2032,
    )
    assert lump[4].payoff == lump[3].end_balance and lump[4].payments == 0
    assert lump[5].start_balance == 0


def mortgage(**kw: Any) -> dict[str, Any]:
    base = {
        "balance": "600000.00",
        "annual_rate": "0.07",
        "monthly_payment": "4652.00",
        "remaining_months": 240,
        "escrow_annual": "6000.00",
        "escrow_property_tax": "3600.00",
    }
    base.update(kw)
    return base


def test_mortgage_flows_into_spending_and_schedule_a() -> None:
    plain = project(scenario(), RULES)
    keep = project(scenario(mortgage=mortgage()), RULES)
    row = keep.rows[0]
    assert row.mortgage is not None and row.housing_cost == row.mortgage.payments + D(6000)
    assert row.spending == plain.rows[0].spending + row.housing_cost
    # Interest ~41.7k + 3.6k property tax beats the standard deduction: Schedule A is used.
    assert row.itemized_deductions is not None and row.deduction_kind == "itemized"
    assert keep.summary.lifetime_mortgage_interest > 0
    payoff = project(
        scenario(
            mortgage=mortgage(policy="payoff", payoff_year=2031, payoff_account_id="alex-old-401k")
        ),
        RULES,
    )
    y2031 = {x.year: x for x in payoff.rows}[2031]
    assert y2031.mortgage is not None and y2031.mortgage.payoff > 0
    assert any(
        w.purpose == "strategy" and w.account_id == "alex-old-401k" for w in y2031.withdrawals
    )
    # Paying off from pre-tax money adds the payoff to AGI in that year.
    k2031 = {x.year: x for x in keep.rows}[2031]
    assert y2031.agi > k2031.agi + y2031.mortgage.payoff * D("0.9")
    assert payoff.summary.mortgage_paid_off_year == 2031
    assert payoff.summary.lifetime_mortgage_interest < keep.summary.lifetime_mortgage_interest


def _null_salt_limit(rules: Any) -> Any:
    salt = rules.federal.itemized.salt
    limit = salt.limit.model_copy(update={"value": None, "todo": "TODO(verify) test fixture"})
    itemized = rules.federal.itemized.model_copy(
        update={"salt": salt.model_copy(update={"limit": limit})}
    )
    return rules.model_copy(
        update={"federal": rules.federal.model_copy(update={"itemized": itemized})}
    )


def test_null_salt_limit_blocks_only_itemizers_over_the_floor() -> None:
    blocked_rules = [_null_salt_limit(r) for r in RULES]
    # Property tax 9,000 + interest: SALT <= $10,000 floor, the null limit is not needed.
    # The stub McCall copy keeps Idaho income tax out of SALT (the seeded copy would add it
    # since a location with no timeline is one open entry).
    small = scenario(locations=[MCCALL_IDAHO], mortgage=mortgage(escrow_property_tax="6000.00"))
    assert project(small, blocked_rules) == project(small, RULES)
    big = mortgage(escrow_annual="20000.00", escrow_property_tax="15000.00")
    with pytest.raises(RulesBlockedError, match=r"federal\.itemized\.salt\.limit"):
        project(scenario(mortgage=big), blocked_rules)


def test_salt_limit_follows_the_statutory_schedule_in_a_projection() -> None:
    """McCall with a mortgage: property tax 15,000 + Idaho income tax is over the $10,000 floor,
    so the SALT limit is read: $40,400 in 2026, +1% a year through 2029, $10,000 from 2030."""
    big = mortgage(escrow_annual="20000.00", escrow_property_tax="15000.00")
    rows = {r.year: r for r in project(scenario(mortgage=big), RULES).rows}
    expected = {2026: "40400", 2027: "40804.00", 2029: "41624.16", 2030: "10000", 2035: "10000"}
    for year, limit in expected.items():
        (entry,) = [t for t in rows[year].trace if t.step == "itemized"]
        assert entry.rules["federal.itemized.salt.limit"] == limit, year
        assert ("federal.itemized.salt.phasedown_threshold" in entry.rules) == (year < 2030)
        assert entry.lines["salt_deductible"] <= Decimal(limit)
