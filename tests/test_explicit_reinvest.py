"""Explicit reinvestment (S1b): surplus, sale proceeds and Social Security are spent unless an
option says otherwise; every deposit is reported by source (synthetic household, zero growth)."""

from __future__ import annotations

import copy
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from planner_api.sample import sample_scenario
from planner_engine.accounts import CashAccount, TaxableAccount, TraditionalIra
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PensionPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from premium_off import premiums_excluded

D = Decimal
ZERO_GROWTH = Assumptions(
    inflation=D(0), returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
)


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")]


def _retired(**extra: Any) -> Scenario:
    """Retired, 20k of pension on 10k of spending: a 10k surplus (no tax: under the deduction)."""
    fields: dict[str, Any] = {
        "start_year": 2026,
        "end_year": 2026,
        "filing_status": FilingStatus.SINGLE,
        "taxpayer": PersonPlan(
            birth_date=date(1950, 1, 1),
            retirement_date=date(2010, 1, 1),
            pension=PensionPlan(annual=D(20000), start_year=2020),
        ),
        "accounts": (
            AccountPlan(account=CashAccount(id="cash", balance=D(1000))),
            AccountPlan(
                account=TaxableAccount(id="brokerage", balance=D(1000), cost_basis=D(1000)),
                asset_mix={"stocks": D(1)},
            ),
        ),
        "spending": SpendingPlan(annual=D(10000)),
        "assumptions": ZERO_GROWTH,
    }
    fields.update(extra)
    return Scenario(**fields)


# Born 1950: on Medicare all of 2026. Part B costs 202.90 x 12 = 2,434.80 (rules/2026.yaml), which
# the pension now pays before any surplus (schema 26 charges health premiums to cash).
PART_B = D("2434.80")


def test_retired_surplus_is_spent_by_default(rules: list[TaxRules]) -> None:
    with premiums_excluded():  # the numbers before premiums were charged
        old = project(_retired(), rules).rows[0]
    assert old.surplus_spent == D(10000) and old.surplus_deposited == 0 and old.reinvested == 0
    assert old.total_spending == D(20000)
    row = project(_retired(), rules).rows[0]
    assert row.health_premiums.medicare_part_b == PART_B
    assert row.surplus_spent == D(10000) - PART_B  # exactly the premium less surplus
    assert row.surplus_deposited == 0 and row.reinvested == 0
    assert row.total_spending == D(20000) - PART_B
    assert row.end_balances == {"cash": D(1000), "brokerage": D(1000)}
    assert any(t.step == "surplus_spent" for t in row.trace)


def test_reinvest_surplus_deposits_and_reports(rules: list[TaxRules]) -> None:
    scenario = _retired(reinvest_surplus=True, reinvest_surplus_to="brokerage")
    with premiums_excluded():  # the numbers before premiums were charged
        old = project(scenario, rules)
    assert old.rows[0].surplus_spent == 0 and old.rows[0].surplus_deposited == D(10000)
    assert old.rows[0].end_balances["brokerage"] == D(11000)
    assert old.summary.lifetime_reinvested == D(10000)
    res = project(scenario, rules)
    row = res.rows[0]
    left = D(10000) - PART_B  # Part B is paid out of the surplus
    assert row.surplus_spent == 0 and row.surplus_deposited == left
    assert row.reinvested == left and row.reinvested_by_source == {"surplus": left}
    assert row.end_balances["brokerage"] == D(1000) + left
    assert res.summary.lifetime_reinvested == left
    assert any(t.step == "surplus" for t in row.trace)


def test_reinvest_surplus_needs_a_target_and_only_taxable_or_cash() -> None:
    with pytest.raises(ValidationError, match="reinvest_surplus_to"):
        _retired(reinvest_surplus=True)
    with pytest.raises(ValidationError, match="not a taxable or cash account"):
        _retired(
            reinvest_surplus=True,
            reinvest_surplus_to="ira",
            accounts=(
                AccountPlan(account=CashAccount(id="cash")),
                AccountPlan(
                    account=TraditionalIra(id="ira", balance=D(1)), asset_mix={"stocks": D(1)}
                ),
            ),
        )


# --- property sale --------------------------------------------------------------------------
def _sale_scenario(**prop: Any) -> Scenario:
    data = sample_scenario()
    data["end_year"] = 2027
    data["taxpayer"].update(
        birth_date="1968-03-15", retirement_date="2020-01-01", wages="0.00", social_security=None
    )
    data["spouse"] = None
    data["filing_status"] = "single"
    data["accounts"] = [
        {"account": {"kind": "cash", "id": "cash", "owner": "taxpayer", "balance": "100000"}},
        {
            "account": {
                "kind": "taxable",
                "id": "brokerage",
                "owner": "taxpayer",
                "balance": "10000",
                "cost_basis": "10000",
            },
            "asset_mix": {"stocks": "1"},
        },
    ]
    data["spending"] = {"annual": "50000", "indexed": False, "one_off": []}
    data["assumptions"]["returns"] = {k: "0" for k in ("stocks", "bonds", "cash", "real_estate")}
    data["assumptions"]["inflation"] = "0"
    data["health"] = {"coverage": [], "household_size": None, "prior_magi": {}}
    data["location"] = None
    data["locations"] = [x for x in sample_scenario()["locations"] if x["id"] == "us-id-mccall"]
    data["home"] = None
    data["properties"] = [
        {
            "id": "lot",
            "label": "Synthetic lot",
            "location_id": "us-id-mccall",
            "value": "500000",
            "growth": "0",
            "purchase_basis": "500000",
            "selling_cost_pct": "0",
            "sold_year": 2026,
            **prop,
        }
    ]
    return Scenario.model_validate(copy.deepcopy(data))


def test_sale_proceeds_are_spent_by_default(rules: list[TaxRules]) -> None:
    row = project(_sale_scenario(), rules).rows[0]
    # 500k arrives as spendable cash (no gain, no tax): 50k planned spending, the rest is extra.
    assert row.sale_proceeds_spent == D(500000)
    assert row.reinvested == 0
    assert row.end_balances["cash"] == D(100000) and row.end_balances["brokerage"] == D(10000)
    assert row.surplus_spent == D(450000) and row.total_spending == D(500000)
    assert row.shortfall == 0


def test_sale_reinvests_when_set_and_reports(rules: list[TaxRules]) -> None:
    row = project(_sale_scenario(sale_proceeds_to="brokerage"), rules).rows[0]
    assert row.reinvested_by_source == {"sale_proceeds": D(500000)}
    assert row.end_balances["brokerage"] == D(510000) - D(50000) + D(50000)  # cash pays spending
    assert row.sale_proceeds_spent == 0


def test_sale_reinvests_a_percentage(rules: list[TaxRules]) -> None:
    row = project(
        _sale_scenario(sale_proceeds_to="brokerage", sale_reinvest_pct="0.4"), rules
    ).rows[0]
    assert row.reinvested_by_source == {"sale_proceeds": D(200000)}
    assert row.end_balances["brokerage"] == D(210000)
    assert row.sale_proceeds_spent == D(300000)


def test_sale_target_must_be_taxable_or_cash() -> None:
    data = sample_scenario()
    data["properties"] = []
    data["accounts"] = [
        {
            "account": {"kind": "roth_ira", "id": "roth", "owner": "taxpayer"},
            "asset_mix": {"stocks": "1"},
        }
    ]
    data["home"] = {
        "location_id": data["locations"][0]["id"],
        "value": "1",
        "sold_year": 2030,
        "sale_proceeds_to": "roth",
    }
    with pytest.raises(ValidationError, match="not a taxable or cash account"):
        Scenario.model_validate(data)


def test_schema_22_migration_keeps_choices_and_adds_the_new_fields() -> None:
    from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario

    data = sample_scenario()
    data["home"] = {
        "location_id": data["locations"][0]["id"],
        "value": "1",
        "sold_year": 2030,
        "sale_proceeds_to": "brokerage",
    }
    up = upgrade_scenario(data, 21, target=22)
    assert SCHEMA_VERSION >= 22
    assert up["reinvest_surplus"] is False and up["reinvest_surplus_to"] is None
    assert up["home"]["sale_proceeds_to"] == "brokerage"
    assert up["home"]["sale_reinvest_pct"] == "1"
    assert up["strategy"]["roth_conversion"]["tax_paid_from"] == "withdrawals"
