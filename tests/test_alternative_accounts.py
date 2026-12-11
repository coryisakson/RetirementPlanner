"""Alternative holdings (A1): presets, growth, sale cost, average-cost basis, step-up, validation.

SYNTHETIC amounts only. Hand calculations are written out in each test.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import ValidationError

from planner_engine.accounts import (
    ALT_PRESETS,
    AlternativeAccount,
    DrawContext,
    TaxTreatment,
    available,
    grow,
    withdraw,
)
from planner_engine.accounts.alternatives import alt_rate, stepped_up
from planner_engine.rules import load_rules_file

D = Decimal
ROOT = Path(__file__).resolve().parents[1]


def _alt(**kw: object) -> AlternativeAccount:
    base: dict[str, object] = {
        "id": "alt1",
        "preset": "art_collectibles",
        "balance": D("100000.00"),
        "cost_basis": D("40000.00"),
    }
    base.update(kw)
    return AlternativeAccount.model_validate(base)


# --- presets (the brief's table; single source of truth) ----------------------------------------


@pytest.mark.parametrize(
    ("preset", "form", "real", "vol", "hold", "sale", "cls"),
    [
        ("gold", "physical", "0.010", "0.16", "0.006", "0.03", "collectible"),
        ("gold", "etf", "0.010", "0.16", "0.004", "0.002", "collectible"),
        ("silver", "physical", "0.010", "0.28", "0.008", "0.06", "collectible"),
        ("silver", "etf", "0.010", "0.28", "0.005", "0.003", "collectible"),
        ("other_metals", "physical", "0.010", "0.24", "0.008", "0.06", "collectible"),
        ("crypto", None, "0.020", "0.65", "0.003", "0.01", "property"),
        ("art_collectibles", None, "0.005", "0.20", "0.010", "0.15", "collectible"),
        ("other", None, "0.000", "0.15", "0", "0.05", "collectible"),
    ],
)
def test_preset_defaults_fill_the_holding(
    preset: str, form: str | None, real: str, vol: str, hold: str, sale: str, cls: str
) -> None:
    kw: dict[str, object] = {"preset": preset}
    if form is not None:
        kw["form"] = form
    a = _alt(**kw)
    assert (a.real_return, a.volatility, a.holding_cost, a.sale_cost, a.tax_class) == (
        D(real),
        D(vol),
        D(hold),
        D(sale),
        cls,
    )


def test_metal_form_defaults_to_physical_and_others_have_none() -> None:
    assert _alt(preset="gold").form == "physical"
    assert _alt(preset="crypto").form is None


def test_every_default_is_editable_and_kept() -> None:
    a = _alt(preset="gold", holding_cost="0.01", sale_cost="0.05", real_return="-0.01")
    assert (a.holding_cost, a.sale_cost, a.real_return) == (D("0.01"), D("0.05"), D("-0.01"))
    assert a.volatility == D("0.16")  # untouched defaults still come from the preset
    b = _alt(preset="other", tax_class="property")  # the user can switch the class
    assert b.tax_class == "property"


def test_presets_table_has_every_preset_and_a_note() -> None:
    assert set(ALT_PRESETS) == {
        "gold",
        "silver",
        "other_metals",
        "crypto",
        "art_collectibles",
        "other",
    }
    assert "history" in ALT_PRESETS["crypto"].note.lower()


# --- growth: inflation + real return - holding cost ---------------------------------------------


def test_assumed_rate_is_inflation_plus_real_return_less_holding_cost() -> None:
    gold = _alt(preset="gold")  # physical: 1.0% real, 0.6% holding
    assert alt_rate(gold, D("0.025")) == D("0.029")  # 2.5 + 1.0 - 0.6
    crypto = _alt(preset="crypto")  # 2.0% real, 0.3% holding
    assert alt_rate(crypto, D("0.03")) == D("0.047")


def test_growth_moves_balance_not_basis_and_traces_the_holding_cost() -> None:
    gold = _alt(preset="gold", balance=D("100000.00"), cost_basis=D("60000.00"))
    updated, rec = grow(gold, alt_rate(gold, D("0.025")))
    # 100,000 x 2.9% = 2,900
    assert updated.total == D("102900.00")
    assert isinstance(updated, AlternativeAccount)
    assert updated.cost_basis == D("60000.00")
    assert rec.interest == rec.dividends == rec.realized_gains == 0  # no yield, ever
    # holding cost shown: 100,000 x 0.6% = 600
    assert rec.trace.lines["holding_cost"] == D("600.00")


def test_growth_never_takes_the_balance_below_zero() -> None:
    a = _alt()
    updated, _ = grow(a, D("-1"))
    assert updated.total == 0


# --- sale: net proceeds, average cost, proportional basis ---------------------------------------


def _ctx() -> DrawContext:
    return DrawContext(
        on=date(2040, 6, 1),
        birth_date=date(1975, 1, 1),
        rules=load_rules_file(ROOT / "rules" / "2026.yaml"),
    )


def test_available_is_the_balance_net_of_the_cost_to_sell() -> None:
    art = _alt()  # 15% to sell
    assert available(art) == D("85000.00")


def test_sale_cost_reduces_proceeds_and_gain_is_net_proceeds_minus_basis() -> None:
    art = _alt()  # value 100,000, basis 40,000, sale cost 15%
    # Raise 42,500 cash: sells 42,500 / 0.85 = 50,000 of value (half the holding).
    # Basis recovered = 40,000 x 50,000 / 100,000 = 20,000; gain = 42,500 - 20,000 = 22,500.
    after, rec = withdraw(art, D("42500.00"), _ctx(), purpose="spending")
    assert isinstance(after, AlternativeAccount)
    assert after.balance == D("50000.00")
    assert after.cost_basis == D("20000.00")
    by = {p.source: p for p in rec.pieces}
    assert by["cost_basis"].amount == D("20000.00")
    assert by["gain"].amount == D("22500.00")
    assert by["gain"].treatment is TaxTreatment.COLLECTIBLE_GAIN
    assert rec.collectible_gain == D("22500.00")
    assert rec.capital_gain == 0  # not in the ordinary long-term line
    assert rec.ordinary_income == 0
    assert "15.0% cost to sell" in rec.trace.description
    assert rec.trace.lines["sale_cost"] == D("7500.00")  # 50,000 - 42,500


def test_crypto_gain_is_a_plain_capital_gain_property_class() -> None:
    c = _alt(preset="crypto", balance=D("50000.00"), cost_basis=D("10000.00"))
    # 1% to sell: take 29,700 cash = 30,000 of value; basis 10,000 x 0.6 = 6,000; gain 23,700.
    after, rec = withdraw(c, D("29700.00"), _ctx(), purpose="spending")
    assert after.total == D("20000.00")
    assert rec.capital_gain == D("23700.00")
    assert rec.collectible_gain == 0


def test_selling_everything_clears_balance_and_basis_exactly() -> None:
    art = _alt()
    after, rec = withdraw(art, available(art), _ctx(), purpose="spending")
    assert isinstance(after, AlternativeAccount)
    assert after.balance == 0
    assert after.cost_basis == 0
    # 85,000 net - 40,000 basis = 45,000 gain
    assert rec.collectible_gain == D("45000.00")


def test_basis_above_value_is_a_loss() -> None:
    a = _alt(balance=D("30000.00"), cost_basis=D("50000.00"), preset="other")  # 5% to sell
    after, rec = withdraw(a, D("28500.00"), _ctx(), purpose="spending")  # all of it
    assert after.total == 0
    assert rec.collectible_gain == D("-21500.00")  # 28,500 - 50,000


def test_cannot_sell_more_than_the_net_value() -> None:
    art = _alt()
    with pytest.raises(ValueError, match="available"):
        withdraw(art, D("85000.01"), _ctx(), purpose="spending")


# --- heirs ---------------------------------------------------------------------------------------


def test_heirs_get_the_value_as_entered_with_a_stepped_up_basis_and_no_sale_cost() -> None:
    art = _alt()
    up = stepped_up(art)
    assert up.balance == D("100000.00")
    assert up.cost_basis == D("100000.00")


# --- validation --------------------------------------------------------------------------------


def test_rejects_negative_balance_and_unknown_preset() -> None:
    with pytest.raises(ValidationError):
        _alt(balance=D("-1"))
    with pytest.raises(ValidationError):
        _alt(preset="platinum_bars")
    with pytest.raises(ValidationError):
        _alt(cost_basis=D("-1"))


def test_rejects_bad_rates_class_and_form() -> None:
    with pytest.raises(ValidationError):
        _alt(sale_cost="1.5")
    with pytest.raises(ValidationError):
        _alt(tax_class="ordinary")
    with pytest.raises(ValidationError):
        _alt(preset="crypto", form="etf")  # no spot crypto ETF here
    with pytest.raises(ValidationError):
        _alt(preset="other_metals", form="etf")
    with pytest.raises(ValidationError):
        _alt(real_return="0.9")


def test_basis_above_balance_is_allowed() -> None:
    assert _alt(balance=D("10.00"), cost_basis=D("20.00")).cost_basis == D("20.00")
