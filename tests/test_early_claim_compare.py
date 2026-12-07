"""Early-claim and reinvest comparison: A = baseline (flag off, the plan's own claim ages, benefit
spent), B = the same plan with `ss_claim_early_reinvest` on. Synthetic scenarios only.

The household is the one in test_ss_early_reinvest.py: taxpayer born 1964-07-02 (primary, ages
64 to 67 in 2028 to 2031), spouse born 1965-03-02, zero growth, zero inflation.
"""

from __future__ import annotations

from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_engine.projection import Scenario, project
from planner_engine.projection.run import project_fixed
from planner_engine.recommend.early_claim import (
    breakeven,
    compare_early_claim,
    overtaken,
)
from planner_engine.rules import TaxRules, load_rules_file
from test_ss_early_reinvest import household

ROOT = Path(__file__).resolve().parents[1]
D = Decimal


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def long_household(**kw: object) -> Scenario:
    """2028 to 2062: the taxpayer is 64 to 98, so 75, 85 and 95 are all in the plan."""
    s = household(years=35, on=False, cash=2_000_000, **kw)  # type: ignore[arg-type]
    return s


def test_a_is_a_plain_run_and_b_is_a_flag_on_run(rules: list[TaxRules]) -> None:
    s = long_household()
    c = compare_early_claim(s, rules)
    plain = project_fixed(s, rules)
    flagged = project_fixed(s.model_copy(update={"ss_claim_early_reinvest": True}), rules)
    assert [y.baseline for y in c.years] == [r.end_total for r in plain.rows]
    assert [y.early for y in c.years] == [r.end_total for r in flagged.rows]
    assert [y.difference for y in c.years] == [
        b.end_total - a.end_total for a, b in zip(plain.rows, flagged.rows, strict=True)
    ]
    assert [y.age for y in c.years] == [r.ages["taxpayer"] for r in plain.rows]
    assert c.baseline.lifetime_federal_tax == plain.summary.lifetime_federal_tax
    assert c.early.lifetime_federal_tax == flagged.summary.lifetime_federal_tax
    assert c.baseline.shortfall_years == plain.summary.shortfall_years
    assert c.early.shortfall_years == flagged.summary.shortfall_years


def test_the_scenario_given_is_not_mutated(rules: list[TaxRules]) -> None:
    s = long_household()
    before = s.model_dump_json()
    compare_early_claim(s, rules)
    assert s.model_dump_json() == before
    assert s.ss_claim_early_reinvest is False
    # a plan that already has the switch on: A is still the baseline
    on = s.model_copy(update={"ss_claim_early_reinvest": True})
    assert compare_early_claim(on, rules).baseline == compare_early_claim(s, rules).baseline


def test_balances_at_75_85_95_nominal_and_real(rules: list[TaxRules]) -> None:
    c = compare_early_claim(long_household(), rules)
    by_age = {y.age: y for y in c.years}
    for side, attr in ((c.baseline, "baseline"), (c.early, "early")):
        assert [b.age for b in side.balances] == [75, 85, 95]
        for b in side.balances:
            assert b.nominal == getattr(by_age[b.age], attr)
            assert b.real == getattr(by_age[b.age], f"{attr}_real")
    # zero inflation: real equals nominal
    assert all(b.real == b.nominal for b in c.early.balances)


def test_reinvestment_account_balance_is_reported_and_inside_the_totals(
    rules: list[TaxRules], client: TestClient
) -> None:
    """ "Of which reinvested Social Security": the flag-on run's `ss-reinvest` balance at 75, 85 and
    95 (none on the baseline side). It is part of B's total, so breakeven (which compares totals)
    counts it."""
    s = long_household()
    c = compare_early_claim(s, rules)
    flagged = project_fixed(s.model_copy(update={"ss_claim_early_reinvest": True}), rules)
    by_age = {r.ages["taxpayer"]: r for r in flagged.rows}
    for b in c.early.balances:
        row = by_age[b.age]
        assert b.reinvested == row.end_balances["ss-reinvest"] > 0
        assert b.reinvested <= row.end_total == b.nominal
        assert b.reinvested_real == b.reinvested  # zero inflation
    assert all(b.reinvested == 0 for b in c.baseline.balances)
    assert [y.early_reinvested for y in c.years] == [
        r.end_balances["ss-reinvest"] for r in flagged.rows
    ]
    assert "reinvested Social Security" in c.note and "own account" in c.note
    out = client.post(
        "/api/strategies/early-claim-compare", json={"scenario": s.model_dump(mode="json")}
    ).json()
    assert [b["reinvested"] for b in out["early"]["balances"]] == [
        str(b.reinvested) for b in c.early.balances
    ]
    assert out["years"][-1]["early_reinvested"] == str(c.years[-1].early_reinvested)
    short = compare_early_claim(household(years=6, on=False), rules)  # ends before 75
    assert [b.reinvested for b in short.early.balances] == [None, None, None]


def test_ages_beyond_the_plan_are_not_available(rules: list[TaxRules]) -> None:
    c = compare_early_claim(household(years=6, on=False), rules)  # ages 64 to 69
    assert [(b.age, b.nominal, b.real) for b in c.early.balances] == [
        (75, None, None),
        (85, None, None),
        (95, None, None),
    ]
    assert [(b.age, b.nominal) for b in c.baseline.balances] == [
        (75, None),
        (85, None),
        (95, None),
    ]
    assert "n/a" in c.note


def test_never_claim_or_no_pia_is_refused(rules: list[TaxRules]) -> None:
    never = long_household().model_copy(update={"never_claim_social_security": True})
    with pytest.raises(ValueError, match="never"):
        compare_early_claim(never, rules)
    s = long_household()
    none = s.model_copy(
        update={
            "taxpayer": s.taxpayer.model_copy(update={"social_security": None}),
            "spouse": s.spouse.model_copy(update={"social_security": None}) if s.spouse else None,
        }
    )
    with pytest.raises(ValueError, match="PIA"):
        compare_early_claim(none, rules)


def test_breakeven_logic() -> None:
    ages = [64, 65, 66, 67, 68]
    d = D
    # leading equal years (no benefit claimed yet) do not count
    assert breakeven(ages, [d(0)] * 5, [d(0)] * 5) is None
    # immediately: B ahead from the first year the two differ
    assert breakeven(ages, [d(0), d(0), d(5), d(6), d(7)], [d(0), d(1), d(9), d(9), d(9)]) == 65
    # behind first, then catches up
    assert (
        breakeven(ages, [d(10), d(10), d(10), d(10), d(10)], [d(0), d(5), d(9), d(10), d(11)]) == 67
    )
    # never
    assert breakeven(ages, [d(10)] * 5, [d(9)] * 5) is None
    # the baseline overtakes after B led
    assert overtaken(ages, [d(0), d(1), d(5), d(9), d(9)], [d(1), d(3), d(6), d(7), d(8)]) == 67
    assert overtaken(ages, [d(0)] * 5, [d(1)] * 5) is None


def test_note_mentions_tax_shortfall_and_breakeven(rules: list[TaxRules]) -> None:
    c = compare_early_claim(long_household(), rules)
    assert "lifetime federal tax" in c.note.lower()
    assert "shortfall" in c.note
    if c.breakeven_age is not None:
        assert f"age {c.breakeven_age}" in c.note


def test_endpoint_matches_the_engine(client: TestClient, rules: list[TaxRules]) -> None:
    s = long_household()
    body = {"scenario": s.model_dump(mode="json")}
    r = client.post("/api/strategies/early-claim-compare", json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    c = compare_early_claim(s, rules)
    assert out["breakeven_age"] == c.breakeven_age
    assert [y["baseline"] for y in out["years"]] == [str(y.baseline) for y in c.years]
    assert [b["age"] for b in out["early"]["balances"]] == [75, 85, 95]
    assert out["note"] == c.note
    # never-claim is a 422 with a message
    bad = {"scenario": {**s.model_dump(mode="json"), "never_claim_social_security": True}}
    r2 = client.post("/api/strategies/early-claim-compare", json=bad)
    assert r2.status_code == 422
    assert project(s, rules).rows  # the plain projection still runs
