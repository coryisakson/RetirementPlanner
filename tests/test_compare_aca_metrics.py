"""ACA metrics on each side of a strategy comparison: lifetime premium tax credit, cliff loss,
over-cap years, tax, ending balance and the conversion split (working years vs the rest).

Run on the synthetic sample scenario with the presets; the values are checked against the same
projections' own summaries and rows, and the split against a hand sum.
"""

from __future__ import annotations

from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.recommend.compare import aca_metrics
from planner_engine.strategies.presets import get_preset

D = Decimal
KEYS = ["no_cap_baseline", "aca_400", "aca_250_csr", "convert_early_shift"]


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def scenario_for(key: str) -> Scenario:
    preset = get_preset(key)
    s = Scenario.model_validate(sample_scenario())
    return s.model_copy(
        update={"strategy": preset.strategy, "law": s.law.model_copy(update=preset.law)}
    )


def run(key: str) -> ProjectionResult:
    return project(scenario_for(key), verified_rules(rules_dir()))


def test_metrics_match_the_projection() -> None:
    for key in KEYS:
        r = run(key)
        m = aca_metrics(r)
        assert m.lifetime_aca_credit == r.summary.lifetime_aca_credit
        assert m.lifetime_aca_cliff_loss == r.summary.lifetime_aca_cliff_loss
        assert m.over_aca_cliff_years == r.summary.over_aca_cliff_years
        assert m.over_aca_target_years == r.summary.over_aca_target_years
        assert m.lifetime_tax == r.summary.lifetime_federal_tax
        assert m.ending_balance == r.summary.ending_balance
        assert m.total_conversions == r.summary.lifetime_conversions
        working = sum((row.conversions for row in r.rows if any(row.working.values())), D(0))
        assert m.working_year_conversions == working
        assert m.working_year_conversions + m.retired_year_conversions == m.total_conversions


def test_no_cap_baseline_has_no_conversions_and_no_target_years() -> None:
    m = aca_metrics(run("no_cap_baseline"))
    assert (m.total_conversions, m.working_year_conversions) == (0, 0)
    assert m.over_aca_target_years == ()


def test_convert_early_shift_moves_conversions_into_working_years() -> None:
    early = aca_metrics(run("convert_early_shift"))
    capped = aca_metrics(run("aca_400"))
    assert early.working_year_conversions > capped.working_year_conversions
    assert early.total_conversions > 0


def compare(client: TestClient, a: str, b: str) -> dict[str, Any]:
    """Compare two presets over the sample, with the law flags of both on the scenario."""
    pa, pb = get_preset(a), get_preset(b)
    scenario = sample_scenario()
    scenario["law"] = {**scenario.get("law", {}), **pa.law, **pb.law}
    resp = client.post(
        "/api/strategies/compare",
        json={
            "scenario": scenario,
            "a": pa.strategy.model_dump(mode="json"),
            "b": pb.strategy.model_dump(mode="json"),
        },
    )
    assert resp.status_code == 200, resp.text
    out: dict[str, Any] = resp.json()
    return out


def test_api_compare_sides_carry_the_aca_metrics(client: TestClient) -> None:
    data = compare(client, "no_cap_baseline", "aca_400")
    # Neither side uses cost sharing, so each side equals its own projection.
    for side, key in (("a", "no_cap_baseline"), ("b", "aca_400")):
        aca, r = data[side]["aca"], run(key)
        assert D(aca["lifetime_aca_credit"]) == r.summary.lifetime_aca_credit
        assert D(aca["lifetime_aca_cliff_loss"]) == r.summary.lifetime_aca_cliff_loss
        assert aca["over_aca_cliff_years"] == list(r.summary.over_aca_cliff_years)
        assert aca["over_aca_target_years"] == list(r.summary.over_aca_target_years)
        assert D(aca["lifetime_tax"]) == r.summary.lifetime_federal_tax
        assert D(aca["ending_balance"]) == r.summary.ending_balance
        assert D(aca["total_conversions"]) == r.summary.lifetime_conversions
        assert D(aca["working_year_conversions"]) + D(aca["retired_year_conversions"]) == D(
            aca["total_conversions"]
        )
    # Additive: the existing fields are still there.
    assert {"strategy", "summary", "chosen"} <= set(data["a"])


def test_api_compare_400_against_250_with_cost_sharing(client: TestClient) -> None:
    data = compare(client, "aca_400", "aca_250_csr")
    b = data["b"]["aca"]
    r = run("aca_250_csr")  # the 250% preset runs with cost sharing on, as the request did
    assert D(b["lifetime_aca_credit"]) == r.summary.lifetime_aca_credit
    assert b["over_aca_target_years"] == list(r.summary.over_aca_target_years)
    assert D(b["total_conversions"]) == r.summary.lifetime_conversions
