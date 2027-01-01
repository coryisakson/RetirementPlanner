"""Who pays the tax a Roth conversion causes while the owner works (S1b rule 5).

Synthetic household: wages 100k, spending 50k, a 20k fixed conversion, 200k in cash (zero growth).
The conversion's tax is the same either way; what differs is where it comes from:
- "withdrawals": extra withdrawals (from cash) pay it and the year's leftover is unchanged;
- "leftover": this year's leftover pays it first, so the leftover spent falls by the tax and no
  withdrawal is needed.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.accounts import CashAccount, RothIra, TraditionalIra
from planner_engine.projection import (
    AccountPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.projection.models import YearRow
from planner_engine.rules import FilingStatus, TaxRules
from planner_engine.strategies.models import RothConversionPlan, StrategyPlan
from shared import ZERO_GROWTH

D = Decimal


def _row(rules: list[TaxRules], *, convert: int, paid_from: str) -> YearRow:
    scenario = Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1980, 1, 1), wages=D(100000), retirement_date=date(2060, 1, 1)
        ),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(200000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(400000)), asset_mix={"bonds": D(1)}
            ),
            AccountPlan(
                account=RothIra(id="roth", contributions=D(1000), first_contribution_year=2015),
                asset_mix={"bonds": D(1)},
            ),
        ),
        spending=SpendingPlan(annual=D(50000)),
        assumptions=ZERO_GROWTH,
        strategy=StrategyPlan(
            roth_conversion=RothConversionPlan(
                kind="fixed" if convert else "none", amount=D(convert), tax_paid_from=paid_from
            )
        ),
    )
    return project(scenario, rules).rows[0]


def test_withdrawals_pay_the_conversion_tax_by_default(rules: list[TaxRules]) -> None:
    base = _row(rules, convert=0, paid_from="withdrawals")
    row = _row(rules, convert=20000, paid_from="withdrawals")
    extra_tax = row.federal_tax - base.federal_tax
    assert row.conversions == D(20000) and extra_tax > 0
    assert row.leftover_spent == base.leftover_spent  # the leftover is not touched
    assert row.withdrawals_total - row.conversions == extra_tax  # cash pays the tax


def test_leftover_pays_the_conversion_tax_first(rules: list[TaxRules]) -> None:
    base = _row(rules, convert=0, paid_from="leftover")
    row = _row(rules, convert=20000, paid_from="leftover")
    extra_tax = row.federal_tax - base.federal_tax
    assert row.leftover_spent == base.leftover_spent - extra_tax
    assert row.withdrawals_total - row.conversions == 0


def test_leftover_short_withdrawals_cover_the_rest(rules: list[TaxRules]) -> None:
    # Wages 100k leave about 37k; a 300k conversion's tax is far more: cash covers the rest.
    scenario_row = _row(rules, convert=300000, paid_from="leftover")
    base = _row(rules, convert=0, paid_from="leftover")
    extra_tax = scenario_row.federal_tax - base.federal_tax
    assert extra_tax > base.leftover_spent
    assert scenario_row.leftover_spent == 0
    assert (
        scenario_row.withdrawals_total - scenario_row.conversions == extra_tax - base.leftover_spent
    )


def test_default_is_leftover() -> None:
    assert RothConversionPlan().tax_paid_from == "leftover"


def test_v22_plans_flip_to_leftover() -> None:
    data = {"strategy": {"roth_conversion": {"tax_paid_from": "withdrawals"}}}
    out = upgrade_scenario(data, 22)
    assert SCHEMA_VERSION >= 23
    assert out["strategy"]["roth_conversion"]["tax_paid_from"] == "leftover"
