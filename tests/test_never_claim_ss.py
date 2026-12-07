"""The plan-level "never claim Social Security" switch (schema 15). Synthetic couple only.

With the flag on no benefit of any kind is paid (own, spousal, survivor); the entered PIAs and claim
ages stay in the scenario. With it off the projection is what it was before the field existed.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.projection import PersonPlan, Scenario, SocialSecurityPlan, project
from planner_engine.rules import TaxRules, load_rules_file
from test_survivor_years import couple

ROOT = Path(__file__).resolve().parents[1]
D = Decimal


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def with_ss(never: bool | None = None, death: int | None = 2032) -> Scenario:
    tp = PersonPlan(
        birth_date=date(1960, 2, 2),
        death_year=death,
        social_security=SocialSecurityPlan(pia_monthly=D(3000), claim_age_years=67),
    )
    sp = PersonPlan(
        birth_date=date(1962, 5, 5),
        social_security=SocialSecurityPlan(pia_monthly=D(1200), claim_age_years=67),
    )
    update: dict[str, object] = {"taxpayer": tp, "spouse": sp}
    if never is not None:
        update["never_claim_social_security"] = never
    return couple().model_copy(update=update)


def test_flag_on_pays_nothing_to_anyone(rules: list[TaxRules]) -> None:
    on = project(with_ss(True), rules)
    off = project(with_ss(False), rules)
    assert sum(r.income.social_security for r in off.rows) > 0
    assert any(r.survivor_benefit > 0 for r in off.rows)
    for r in on.rows:
        assert r.income.social_security == 0
        assert r.survivor_benefit == 0
        assert r.income.taxable_social_security == 0
    assert on.summary.social_security_start == {"taxpayer": None, "spouse": None}
    assert any(t.step == "never_claim_social_security" for t in on.rows[0].trace)
    assert sum(r.federal_tax for r in on.rows) != sum(r.federal_tax for r in off.rows)


def test_flag_keeps_the_entered_inputs(rules: list[TaxRules]) -> None:
    s = with_ss(True)
    project(s, rules)
    assert s.taxpayer.social_security is not None
    assert s.taxpayer.social_security.pia_monthly == D(3000)
    assert s.spouse is not None and s.spouse.social_security is not None
    assert s.spouse.social_security.claim_age_years == 67


def test_flag_off_is_the_same_as_absent(rules: list[TaxRules]) -> None:
    assert project(with_ss(False), rules) == project(with_ss(None), rules)
    assert Scenario.model_fields["never_claim_social_security"].default is False


def test_migration_from_v14() -> None:
    data = with_ss().model_dump(mode="json")
    data.pop("never_claim_social_security", None)
    up = upgrade_scenario(data, 14)
    assert SCHEMA_VERSION == 15
    assert up["never_claim_social_security"] is False
