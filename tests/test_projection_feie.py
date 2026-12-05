"""FEIE checkboxes on a location timeline segment, wired into the projection.

Golden years are hand calculations written out below (2026 rules: MFJ standard deduction
32,200; MFJ brackets 10% to 24,800, 12% to 100,800, 22% to 211,400, 24% to 403,550, so the tax
at 211,400 is 35,932; maximum exclusion 132,900; housing base 16% = 21,264; Notice 2026-25
Stuttgart limit 46,100; below 100,000 the Tax Table: $50 rows taxed at their midpoint). The
households have no accounts, so there is no interest, no withdrawal and no contribution: the
year's federal return is wages, pensions and the Form 2555 lines only. The German tax and the
simplified foreign tax credit run too; the golden figures are the federal lines.

Sources: Form 2555 (2026) and instructions https://www.irs.gov/pub/irs-pdf/f2555.pdf,
https://www.irs.gov/instructions/i2555; Notice 2026-25 https://www.irs.gov/pub/irs-drop/n-26-25.pdf;
Foreign Earned Income Tax Worksheet, 2025 Form 1040 instructions line 16
https://www.irs.gov/pub/irs-pdf/i1040gi.pdf; Pub. 54 ch. 4 (bona fide residence covers the part
years at either end once met) https://www.irs.gov/pub/irs-pdf/p54.pdf.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from pathlib import Path
from typing import Any

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import upgrade_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.projection.feie import election_notes
from planner_engine.recommend.compare import compare_scenarios
from planner_engine.recommend.levers import analyze_levers
from planner_engine.step import NO_EARNED_INCOME

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
STUTTGART = SEEDS["de-stuttgart"].model_dump(mode="json")


def household(
    tp_wages: str,
    sp_wages: str,
    feie: dict[str, Any],
    *,
    pension: str | None = None,
    end_year: int = 2027,
) -> Scenario:
    """MFJ, taxpayer born 1981 and spouse 1983 (45 and 43 at the end of 2026), in Stuttgart
    from 2026 with EUR at 1.00 USD; no accounts, no spending."""
    tp: dict[str, Any] = {"birth_date": "1981-06-01", "wages": tp_wages}
    if pension is not None:
        tp["pension"] = {"annual": pension, "start_year": 2020}
    return Scenario.model_validate(
        {
            "start_year": 2026,
            "end_year": end_year,
            "filing_status": "mfj",
            "taxpayer": tp,
            "spouse": {"birth_date": "1983-06-01", "wages": sp_wages},
            "accounts": [],
            "spending": {"annual": "0"},
            "assumptions": {"fx": {"EUR": "1.00"}},
            "locations": [copy.deepcopy(STUTTGART)],
            "location_timeline": [
                {"location_id": "de-stuttgart", "start_year": 2026, "feie": feie}
            ],
        }
    )


def run(s: Scenario) -> ProjectionResult:
    return project(s, RULES)


def first(s: Scenario) -> tuple[Any, Any]:
    """(row 2026 with the boxes as given, row 2026 with every box unchecked)."""
    return run(s).rows[0], run(s.without_feie()).rows[0]


ON: dict[str, Any] = {"claim_feie": True}


def test_mfj_both_spouses_full_year_with_housing() -> None:
    """g23 numbers, both spouses abroad all of 2026 (bona fide residence: the stay includes the
    whole of 2026), housing 30,000 put on the taxpayer (the joint method).

    Taxpayer: wages 200,000. Part VI: 28 = 30,000; 29b = 46,100 (Stuttgart, full year);
      30 = 30,000; 32 = 21,264; 33 = 8,736; 34 = 200,000; 35 = 1.000; 36 = 8,736.
      Part VII: 40 = 132,900; 41 = 191,264; 42 = 132,900. 45 = 141,636.
    Spouse: wages 150,000. 40 = 132,900; 41 = 150,000; 42 = 132,900. 45 = 132,900.
    Schedule 1 line 8d = 274,536. AGI = 350,000 - 274,536 = 75,464. Taxable = 75,464 - 32,200
      = 43,264.
    FEITW: 3 = 43,264 + 274,536 = 317,800. 4 = 35,932 + 24% x 106,400 (25,536) = 61,468.
      5 = 35,932 + 24% x 63,136 (15,152.64) = 51,084.64. 6 = 10,383.36 -> 10,383.
    Stacking effect: the Tax Table on 43,264 (row 43,250-43,300, midpoint 43,275) = 2,480 + 12%
      x 18,475 (2,217) = 4,697; 10,383 - 4,697 = 5,686.
    Without FEIE: AGI 350,000, taxable 317,800, tax 61,468 (no NIIT: no investment income).
    """
    housing = {"claim_feie": True, "claim_housing_exclusion": True, "housing_expenses": "30000"}
    row, plain = first(household("200000", "150000", {"taxpayer": housing, "spouse": ON}))
    f = row.feie
    assert f is not None
    tp, sp = f.people
    assert (tp.owner, tp.test, tp.qualifying_days) == ("taxpayer", "bona_fide_residence", 365)
    assert tp.lines["29b"] == D("46100") and tp.lines["32"] == D("21264.00")
    assert tp.housing_exclusion == D("8736.00") and tp.exclusion == D("132900.00")
    assert tp.total_exclusion == D("141636.00")
    assert sp.exclusion == D("132900.00") and sp.total_exclusion == D("132900.00")
    assert f.excluded == D("274536")
    assert row.agi == D("75464") and row.taxable_income == D("43264")
    assert row.income_tax == D("10383") and row.federal_tax == D("10383")
    assert f.stacking_effect == D("5686")
    assert plain.feie is None and plain.federal_tax == D("61468")
    assert f.federal_tax_without == D("61468")
    # Tax saved includes the foreign tax credit lost on the excluded wages (IRC 911(d)(6)).
    assert f.foreign_tax_credit <= f.foreign_tax_credit_without
    assert f.tax_saved == (f.federal_tax_without - f.foreign_tax_credit_without) - (
        f.federal_tax - f.foreign_tax_credit
    )
    assert row.local_tax == plain.local_tax  # Germany taxes the wages either way


def test_mfj_one_spouse_claims() -> None:
    """g24 numbers: the taxpayer (wages 120,000) claims; the spouse (wages 60,000) does not.

    Taxpayer 42 = min(132,900, 120,000) = 120,000. AGI = 180,000 - 120,000 = 60,000. Taxable =
      27,800. FEITW: 3 = 147,800; 4 = 11,600 + 22% x 47,000 = 21,940; 5 = 11,600 + 22% x 19,200
      = 15,824; 6 = 6,116.
    Without: taxable 147,800, tax 21,940; the exclusion lowers federal tax by 15,824.
    """
    row, plain = first(household("120000", "60000", {"taxpayer": ON}))
    f = row.feie
    assert f is not None and len(f.people) == 1
    assert f.people[0].exclusion == D("120000.00")
    assert row.agi == D("60000") and row.taxable_income == D("27800")
    assert row.federal_tax == D("6116") and plain.federal_tax == D("21940")
    assert f.federal_tax_without - f.federal_tax == D("15824")


def test_partial_first_year_arrival_august_14() -> None:
    """Arrival 2026-08-14 (the Form 2555 instructions' line 31 example: 140 days), staying to
    the end of the plan (2027), so the stay includes all of 2027: bona fide residence ("auto").

    Wage share = 140 / 365 = 0.383562; foreign wages = 100,000 x 0.383562 = 38,356.20 -> line 19
      38,356. 39 = 140 / 365 -> 0.384; 40 = 132,900 x 0.384 = 51,033.60; 41 = 38,356; 42 = 38,356.
    AGI = 100,000 - 38,356 = 61,644. Taxable = 29,444.
    FEITW: 3 = 67,800 -> Tax Table row 67,800-67,850 (67,825): 2,480 + 12% x 43,025 (5,163) =
      7,643. 5 = 38,356 -> row 38,350-38,400 (38,375): 2,480 + 12% x 13,575 (1,629) = 4,109.
      6 = 3,534.
    Without: taxable 67,800, tax 7,643. 2027 is a full year: the whole 2027 wage is foreign.
    """
    claim = {"claim_feie": True, "arrival_date": "2026-08-14"}
    s = household("100000", "0", {"taxpayer": claim})
    r = run(s)
    row, plain = r.rows[0], run(s.without_feie()).rows[0]
    f = row.feie
    assert f is not None
    tp = f.people[0]
    assert (tp.test, tp.qualifying_days) == ("bona_fide_residence", 140)
    assert tp.lines["19"] == D("38356") and tp.lines["39"] == D("0.384")
    assert tp.limit == D("51033.60") and tp.exclusion == D("38356")
    assert row.agi == D("61644") and row.taxable_income == D("29444")
    assert row.federal_tax == D("3534") and plain.federal_tax == D("7643")
    nxt = r.rows[1].feie
    assert nxt is not None and nxt.people[0].qualifying_days == 365


def test_partial_year_without_a_whole_year_uses_physical_presence() -> None:
    """Arrival 2026-08-14 and departure 2027-06-30: no whole calendar year abroad, so "auto"
    takes the physical presence test; full days = 320 (dates exclusive) < 330: not met."""
    claim = {"claim_feie": True, "arrival_date": "2026-08-14", "departure_date": "2027-06-30"}
    row, plain = first(household("100000", "0", {"taxpayer": claim}))
    f = row.feie
    assert f is not None
    tp = f.people[0]
    assert tp.test == "physical_presence" and not tp.eligible and tp.exclusion == 0
    assert tp.warning is not None and "Does not qualify" in tp.warning
    assert row.federal_tax == plain.federal_tax


def test_retired_household_excludes_exactly_zero() -> None:
    """Retired in Stuttgart on a 60,000 pension, both boxes checked: no wages, so line 27 = 0,
    line 42 = 0, and every number equals the unchecked run (FEIE never covers pensions)."""
    s = household("0", "0", {"taxpayer": ON, "spouse": ON}, pension="60000", end_year=2030)
    on, off = run(s), run(s.without_feie())
    for a, b in zip(on.rows, off.rows, strict=True):
        assert a.feie is not None and b.feie is None
        assert a.feie.excluded == 0 and a.feie.tax_saved == 0
        assert all(p.exclusion == 0 and p.warning == NO_EARNED_INCOME for p in a.feie.people)
        for k in ("agi", "taxable_income", "federal_tax", "foreign_tax_credit", "local_tax"):
            assert getattr(a, k) == getattr(b, k), k
        assert a.end_total == b.end_total
    assert on.summary.lifetime_feie_exclusion == 0
    assert on.summary.score == off.summary.score
    assert on.summary.lifetime_us_and_local_tax == off.summary.lifetime_us_and_local_tax


def test_unchecked_boxes_reproduce_the_sample_exactly() -> None:
    """The sample plan with a Stuttgart segment: unchecked boxes (with other fields set) give the
    same rows as a segment with no FEIE entry at all."""
    base = sample_scenario()
    base["locations"] = [copy.deepcopy(STUTTGART)]
    base["assumptions"]["fx"] = {"EUR": "1.10"}
    base["location_timeline"] = [{"location_id": "de-stuttgart", "start_year": 2026}]
    unchecked = copy.deepcopy(base)
    off = {"claim_feie": False, "claim_housing_exclusion": True, "housing_expenses": "20000"}
    unchecked["location_timeline"][0]["feie"] = {"taxpayer": off, "spouse": {}}
    a = run(Scenario.model_validate(base))
    b = run(Scenario.model_validate(unchecked))
    assert a.rows == b.rows and a.summary == b.summary
    assert all(r.feie is None for r in b.rows)


def test_schema_v9_plan_loads_unchanged_with_feie_off() -> None:
    v9 = sample_scenario()
    v9["locations"] = [{k: v for k, v in STUTTGART.items() if k != "feie_housing_location"}]
    v9["assumptions"]["fx"] = {"EUR": "1.10"}
    v9["location_timeline"] = [{"location_id": "de-stuttgart", "start_year": 2035}]
    v10 = upgrade_scenario(v9, 9)
    assert v10["location_timeline"][0]["feie"] == {}
    assert v10["locations"][0]["feie_housing_location"] == "DE-stuttgart"
    a, b = run(Scenario.model_validate(v9)), run(Scenario.model_validate(v10))
    assert a.rows == b.rows and a.summary == b.summary


def test_feie_needs_a_location_abroad() -> None:
    data = household("1", "0", {}).model_dump(mode="json")
    data["locations"] = [SEEDS["us-id-mccall"].model_dump(mode="json")]
    data["location_timeline"] = [
        {"location_id": "us-id-mccall", "start_year": 2026, "feie": {"taxpayer": ON}}
    ]
    try:
        Scenario.model_validate(data)
    except ValueError as err:
        assert "location abroad" in str(err)
    else:
        raise AssertionError("FEIE on a US location must not validate")


def test_ira_compensation_excludes_excluded_wages() -> None:
    """Pub. 590-A: excluded foreign earned income is not compensation. Wages 50,000, all
    excluded: a 7,500 Roth IRA contribution has no compensation behind it (none accepted);
    unchecked, the whole 7,500 goes in."""
    s = household("50000", "0", {"taxpayer": ON})
    data = s.model_dump(mode="json")
    data["accounts"] = [
        {
            "account": {"kind": "roth_ira", "id": "roth", "owner": "taxpayer"},
            "asset_mix": {"cash": "1"},
            "contributions": {"amount": "7500", "indexed": False},
        }
    ]
    s = Scenario.model_validate(data)
    on, off = run(s).rows[0], run(s.without_feie()).rows[0]
    assert on.feie is not None and on.feie.people[0].ira_compensation_excluded == D("50000.00")
    assert on.contributions == 0
    assert off.contributions == D("7500.00")


def test_revocation_and_reelection_are_flagged() -> None:
    data = household("100000", "0", {"taxpayer": ON}, end_year=2034).model_dump(mode="json")
    data["location_timeline"] = [
        {"location_id": "de-stuttgart", "start_year": 2026, "feie": {"taxpayer": ON}},
        {"location_id": "de-stuttgart", "start_year": 2028, "feie": {}},
        {"location_id": "de-stuttgart", "start_year": 2030, "feie": {"taxpayer": ON}},
    ]
    s = Scenario.model_validate(data)
    assert "revokes the election from 2028" in election_notes(s, "taxpayer", 2028)[0]
    assert "needs IRS consent" in election_notes(s, "taxpayer", 2030)[0]
    assert election_notes(s, "taxpayer", 2034) == []  # 2034 > 2028 + 5
    r = run(s)
    row_2030 = next(x for x in r.rows if x.year == 2030)
    assert row_2030.feie is not None and any("IRS consent" in n for n in row_2030.feie.notes)


def test_comparison_lists_years_abroad_with_and_without() -> None:
    s = household("120000", "60000", {"taxpayer": ON})
    on, off = run(s), run(s.without_feie())
    c = compare_scenarios([("with FEIE", on), ("without FEIE", off)], s.comparison)
    assert [y.year for y in c.feie_years] == [2026, 2027]
    y = c.feie_years[0]
    assert y.excluded == (D("120000"), D("0"))
    assert y.federal_tax == (D("6116"), D("21940"))
    m = next(x for x in c.metrics if x.key == "lifetime_feie_exclusion")
    assert m.values[1] == 0 and m.values[0] is not None and m.values[0] > 0


def test_levers_run_feie_candidates_and_recommend_only_on_a_lower_score() -> None:
    s = household("120000", "0", {}, end_year=2028)
    a = analyze_levers(s, RULES)
    rows = [x for x in a.rows if x.lever == "feie"]
    assert len(rows) == 2 and all(x.ran for x in rows)  # one per person, box flipped on
    for x in rows:
        assert x.savings is not None
    if a.recommendation is not None and "foreign earned income" in a.recommendation.label:
        best = next(x for x in rows if x.label == a.recommendation.label)
        assert best.savings is not None and best.savings > 0
    us = s.model_dump(mode="json")
    us["locations"] = [SEEDS["us-id-mccall"].model_dump(mode="json")]
    us["location_timeline"] = [{"location_id": "us-id-mccall", "start_year": 2026}]
    b = analyze_levers(Scenario.model_validate(us), RULES)
    na = [x for x in b.rows if x.lever == "feie"]
    assert len(na) == 1 and not na[0].ran and na[0].not_applicable == "no years abroad"


# --- properties ----------------------------------------------------------------------------------

WAGES = st.integers(min_value=0, max_value=400_000).map(str)


@settings(max_examples=20, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(tp=WAGES, sp=WAGES, housing=st.booleans(), spouse_claims=st.booleans())
def test_claiming_never_raises_federal_tax_and_stays_within_limits(
    tp: str, sp: str, housing: bool, spouse_claims: bool
) -> None:
    claim = {"claim_feie": True, "claim_housing_exclusion": housing, "housing_expenses": "40000"}
    feie: dict[str, Any] = {"taxpayer": claim}
    if spouse_claims:
        feie["spouse"] = ON
    s = household(tp, sp, feie, end_year=2026)
    row, plain = first(s)
    f = row.feie
    assert f is not None
    # Federal tax: never higher with the exclusion (the FEITW stacks, it never adds income).
    assert row.federal_tax <= plain.federal_tax
    # The FTC disallowance: the credit never grows, local tax is unchanged, US tax after the
    # credit is never negative, so US + local tax is at least the local tax.
    assert row.foreign_tax_credit <= plain.foreign_tax_credit
    assert row.local_tax == plain.local_tax
    assert row.us_tax >= 0 and row.us_tax + row.local_tax >= row.local_tax
    for p in f.people:
        assert p.exclusion <= p.foreign_earned_income
        assert p.exclusion <= p.limit
        assert p.total_exclusion <= p.foreign_earned_income
        assert p.limit <= RULES[0].federal.feie.max_exclusion.value  # type: ignore[operator]
