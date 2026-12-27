"""ACA cliff strategy presets: valid StrategyPlans that run clean on the (synthetic) sample
scenario and are served by the strategy catalog."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.strategies.models import StrategyPlan
from planner_engine.strategies.presets import ACA_BUFFER_USD, PRESETS, get_preset
from premium_off import premiums_excluded

KEYS = ["no_cap_baseline", "aca_400", "aca_250_csr", "convert_early_shift"]


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def run(key: str) -> ProjectionResult:
    preset = get_preset(key)
    s = Scenario.model_validate(sample_scenario())
    s = s.model_copy(
        update={"strategy": preset.strategy, "law": s.law.model_copy(update=preset.law)}
    )
    return project(s, verified_rules(rules_dir()))


def test_four_presets_in_order() -> None:
    assert [p.key for p in PRESETS] == KEYS


def test_presets_are_valid_strategy_plans() -> None:
    for p in PRESETS:
        assert StrategyPlan.model_validate(p.strategy.model_dump()) == p.strategy


def test_no_cap_baseline_is_the_default_strategy() -> None:
    p = get_preset("no_cap_baseline")
    assert p.strategy == StrategyPlan()
    assert p.law == {}


def test_cap_presets_carry_the_buffer_and_the_cap() -> None:
    for key, pct in [("aca_400", 400), ("aca_250_csr", 250), ("convert_early_shift", 400)]:
        st = get_preset(key).strategy
        assert st.withdrawal.kind == "cap_fill"
        assert (st.withdrawal.magi_cap_fpl_pct, st.withdrawal.magi_buffer_usd) == (
            pct,
            ACA_BUFFER_USD,
        )
        c = st.roth_conversion
        assert (c.kind, c.threshold) == ("fill_to_threshold", "aca_target")
        assert c.aca_target_fpl_pct == pct
        assert (c.limits.aca_fpl_pct, c.limits.aca_buffer_usd) == (pct, 5_000)
    assert ACA_BUFFER_USD == 5_000


def test_only_the_250_preset_turns_on_cost_sharing() -> None:
    assert get_preset("aca_250_csr").law == {"aca_cost_sharing": True}
    assert "cost-sharing" in get_preset("aca_250_csr").description
    for key in ["no_cap_baseline", "aca_400", "convert_early_shift"]:
        assert get_preset(key).law == {}


# Shortfall years of each preset on the sample once premiums are charged (the baseline pays about
# 313,600 of ACA and Medicare premiums over the run, and the growth those dollars would have earned,
# on a plan that ended 766,515 ahead without them). Re-recorded when a location with no timeline
# became one open entry (the sample now pays Idaho income tax): was (2065,), (2065,), (2035,) and
# (2063, 2064, 2065).
CHARGED_SHORTFALL_YEARS: dict[str, tuple[int, ...]] = {
    "no_cap_baseline": (2064, 2065),
    "aca_400": (2064, 2065),
    "aca_250_csr": (2035,),
    "convert_early_shift": (2060, 2061, 2062, 2063, 2064, 2065),
}


@pytest.mark.parametrize("key", KEYS)
def test_each_preset_runs_clean_on_the_sample(key: str) -> None:
    """The sample's 105,000 of spending was set when premiums were not charged (schema 26): without
    the charge every preset still has no shortfall year. With it the sample also pays its ACA and
    Medicare premiums and runs short late (or, at 250% FPL, in 2035)."""
    with premiums_excluded():
        old = run(key)
    assert old.rows and old.summary.shortfall_years == ()
    res = run(key)
    assert res.rows
    assert res.summary.shortfall_years == CHARGED_SHORTFALL_YEARS[key]
    assert res.summary.lifetime_health_premiums > 0


def test_baseline_preset_matches_the_unchanged_default() -> None:
    s = Scenario.model_validate(sample_scenario())
    plain = project(s, verified_rules(rules_dir()))
    assert run("no_cap_baseline").summary == plain.summary


def test_cap_presets_have_no_avoidable_over_cap_years_on_the_sample() -> None:
    assert run("convert_early_shift").summary.over_aca_target_years == ()
    # Leftover income while working is spent, not deposited, so the brokerage that used to fill
    # the early retirement years is smaller: 2035 (cash and taxable exhausted, before Social
    # Security) now draws pre-tax money over the 400% cap. Intended change of the leftover rule.
    assert run("aca_400").summary.over_aca_target_years == (2035,)
    # At 250% the only years over are those where Sam's Social Security (claimed at 64, 2034)
    # starts: mandatory income the cap cannot move. With the premium charged (schema 26) the
    # ACA premium is paid from the same money, so 2033 also needs pre-tax money over the cap and
    # 2034 no longer does; without the charge the old years hold.
    with premiums_excluded():
        assert all(y >= 2034 for y in run("aca_250_csr").summary.over_aca_target_years)
    assert run("aca_250_csr").summary.over_aca_target_years == (2033, 2035)


def test_convert_early_shift_converts_in_working_years() -> None:
    res = run("convert_early_shift")
    working = [r.conversions for r in res.rows if any(r.working.values()) and r.conversions > 0]
    assert working, "expected conversions while someone is still working"
    # The cap-only preset leaves the same working years alone or converts less.
    cap_only = sum(r.conversions for r in run("aca_400").rows if any(r.working.values()))
    assert sum(working) > cap_only


def test_catalog_serves_the_presets(client: TestClient) -> None:
    body = client.get("/api/strategies").json()
    presets = {p["key"]: p for p in body["presets"]}
    assert list(presets) == KEYS
    assert presets["aca_250_csr"]["law"] == {"aca_cost_sharing": True}
    assert presets["aca_400"]["strategy"]["withdrawal"]["magi_buffer_usd"] == 5_000
    StrategyPlan.model_validate(presets["convert_early_shift"]["strategy"])
