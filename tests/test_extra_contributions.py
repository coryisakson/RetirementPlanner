"""Dated extra contributions per account (`ContributionPlan.extra`) and a fixed return per account
(`AccountPlan.return_override`), schema 25. SYNTHETIC households, hand calculations in each
docstring. Zero growth unless a test says otherwise, so every balance change is a contribution.
Existing results are unchanged: the rest of the suite (including every golden test) runs as before,
and a scenario without the new fields projects identically to one that sets them to their defaults.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import ValidationError

from planner_engine.accounts import (
    AlternativeAccount,
    CashAccount,
    EmployerPlan,
    PlanFeatures,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.markets.returns import MixReturns, YearlyPath
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    ExtraContribution,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

D = Decimal
ZERO = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")]


def _plan_401k(contributions: ContributionPlan, retire: date) -> AccountPlan:
    return AccountPlan(
        account=EmployerPlan(
            id="k",
            employer="Synthetic Co",
            features=PlanFeatures(allows_after_tax=True),
        ),
        asset_mix={"stocks": D(1)},
        contributions=contributions,
        current_employer=True,
    )


def _worker(
    contributions: ContributionPlan,
    *,
    end: int = 2028,
    retire: date = date(2040, 1, 1),
    inflation: str = "0",
) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=end,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1980, 1, 1), wages=D(200000), retirement_date=retire),
        accounts=(
            _plan_401k(contributions, retire),
            AccountPlan(
                account=TaxableAccount(id="brokerage", balance=D(100000), cost_basis=D(100000)),
                asset_mix={"stocks": D(1)},
            ),
        ),
        spending=SpendingPlan(annual=D(50000), indexed=False),
        assumptions=Assumptions(inflation=D(inflation), returns=ZERO),
    )


def _contributed(res_scenario: Scenario, rules: list[TaxRules]) -> list[Decimal]:
    return [r.contributions for r in project(res_scenario, rules).rows]


def test_extra_after_tax_for_two_years_only(rules: list[TaxRules]) -> None:
    """After-tax 100 extra in 2027 and 2028 on an account with no usual contributions: 0, 100, 100
    arrive (nothing before 2027, nothing the year the window is over), and the plan's after-tax
    balance is 0, 100, 200 with zero growth."""
    plan = ContributionPlan(
        extra=(ExtraContribution(start_year=2027, end_year=2028, after_tax=D(100)),)
    )
    res = project(_worker(plan), rules)
    assert [r.contributions for r in res.rows] == [D(0), D(100), D(100)]
    assert [r.end_balances["k"] for r in res.rows] == [D(0), D(100), D(200)]
    assert [r.shortfall for r in res.rows] == [D(0)] * 3


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        (2027, 2027, [0, 100, 0]),  # one year: both ends inclusive
        (2026, 2028, [100, 100, 100]),  # the whole run
        (2028, 2030, [0, 0, 100]),  # a window that runs past the plan's last year
        (2020, 2025, [0, 0, 0]),  # entirely before the plan: nothing
    ],
)
def test_window_boundaries(
    start: int, end: int, expected: list[int], rules: list[TaxRules]
) -> None:
    plan = ContributionPlan(
        extra=(ExtraContribution(start_year=start, end_year=end, after_tax=D(100)),)
    )
    assert _contributed(_worker(plan), rules) == [D(x) for x in expected]


def test_extra_adds_to_the_usual_amount_and_outlives_its_end_year(rules: list[TaxRules]) -> None:
    """Usual after-tax 500 through 2027 (no inflation), extra 100 in 2027-2028: 500, 500 + 100,
    then the usual stops after 2027 and only the extra 100 is left in 2028 (the plan's
    `end_year` does not cut a dated extra)."""
    plan = ContributionPlan(
        after_tax=D(500),
        end_year=2027,
        extra=(ExtraContribution(start_year=2027, end_year=2028, after_tax=D(100)),),
    )
    assert _contributed(_worker(plan), rules) == [D(500), D(600), D(100)]


def test_extra_is_cut_pro_rata_in_the_retirement_year(rules: list[TaxRules]) -> None:
    """Retiring 2028-07-01: six whole months worked, so half of 2028 (the same fraction that cuts
    the usual amounts). Extra 100 for 2027-2029: 100, 100 x 6/12 = 50, then none after retiring."""
    plan = ContributionPlan(
        extra=(ExtraContribution(start_year=2027, end_year=2029, after_tax=D(100)),)
    )
    scenario = _worker(plan, end=2029, retire=date(2028, 7, 1))
    assert _contributed(scenario, rules)[1:] == [D(100), D(50), D(0)]


def test_extra_is_not_cut_when_the_account_is_not_while_working(rules: list[TaxRules]) -> None:
    """A brokerage deposit (no plan limit) of 100 extra in 2028-2029 with `while_working` off keeps
    arriving after the owner retires on 2028-07-01: 100 in each year, not 50 and 0."""
    scenario = _worker(ContributionPlan(), end=2029, retire=date(2028, 7, 1))
    plan = ContributionPlan(
        while_working=False,
        extra=(ExtraContribution(start_year=2028, end_year=2029, amount=D(100)),),
    )
    accounts = (
        scenario.accounts[0],
        scenario.accounts[1].model_copy(update={"contributions": plan}),
    )
    scenario = scenario.model_copy(update={"accounts": accounts})
    assert _contributed(scenario, rules)[2:] == [D(100)] * 2


def test_extra_is_nominal_unless_indexed(rules: list[TaxRules]) -> None:
    """2% inflation from 2026. Not indexed: exactly 100 in 2027 and 2028. Indexed: start-year
    dollars, so 100 x 1.02 = 102.00 in 2027 and 100 x 1.02^2 = 104.04 in 2028."""
    flat = ContributionPlan(
        extra=(ExtraContribution(start_year=2027, end_year=2028, after_tax=D(100)),)
    )
    assert _contributed(_worker(flat, inflation="0.02"), rules) == [D(0), D(100), D(100)]
    idx = ContributionPlan(
        extra=(ExtraContribution(start_year=2027, end_year=2028, after_tax=D(100), indexed=True),)
    )
    assert _contributed(_worker(idx, inflation="0.02"), rules) == [D(0), D("102.00"), D("104.04")]


def test_two_extras_in_the_same_year_add(rules: list[TaxRules]) -> None:
    plan = ContributionPlan(
        extra=(
            ExtraContribution(start_year=2027, end_year=2027, after_tax=D(100)),
            ExtraContribution(start_year=2027, end_year=2028, after_tax=D(30)),
        )
    )
    assert _contributed(_worker(plan), rules) == [D(0), D(130), D(30)]


def test_extra_is_still_held_to_the_plan_and_the_limits(rules: list[TaxRules]) -> None:
    """A plan that does not allow after-tax money refuses it, extra or not."""
    scenario = _worker(
        ContributionPlan(
            extra=(ExtraContribution(start_year=2027, end_year=2027, after_tax=D(100)),)
        )
    )
    accounts = list(scenario.accounts)
    accounts[0] = accounts[0].model_copy(
        update={"account": accounts[0].account.model_copy(update={"features": PlanFeatures()})}
    )
    with pytest.raises(ValueError, match="does not allow after-tax"):
        project(scenario.model_copy(update={"accounts": tuple(accounts)}), rules)


def test_extra_validation() -> None:
    with pytest.raises(ValidationError, match="before start_year"):
        ExtraContribution(start_year=2028, end_year=2027, after_tax=D(1))
    with pytest.raises(ValidationError, match="give an amount"):
        ExtraContribution(start_year=2027, end_year=2028)
    with pytest.raises(ValidationError):
        ExtraContribution(start_year=2027, end_year=2028, after_tax=D(-1))


def test_defaults_change_nothing(rules: list[TaxRules]) -> None:
    """A scenario that never mentions the new fields is the one that sets them to their defaults,
    and an old stored scenario (no `extra`, no `return_override` keys) still loads."""
    base = _worker(ContributionPlan(after_tax=D(500)))
    explicit = _worker(ContributionPlan(after_tax=D(500), extra=()))
    assert project(base, rules).model_dump_json() == project(explicit, rules).model_dump_json()
    stored = base.model_dump(mode="json")
    for item in stored["accounts"]:
        item.pop("return_override")
        if item.get("contributions"):
            item["contributions"].pop("extra")
    assert Scenario.model_validate(stored) == base


# --- fixed return per account -------------------------------------------------------------------


def _saver(override: str | None, *, stocks: str = "0.06", account: str = "ira") -> Scenario:
    accounts: dict[str, AccountPlan] = {
        "ira": AccountPlan(
            account=TraditionalIra(id="ira", balance=D(100000)),
            asset_mix={"stocks": D(1)},
            return_override=None if override is None else D(override),
        ),
        "cash": AccountPlan(
            account=CashAccount(id="cash", balance=D(100000)),
            return_override=None if override is None else D(override),
        ),
    }
    return Scenario(
        start_year=2026,
        end_year=2028,
        filing_status=FilingStatus.SINGLE,
        # Born 1980: under 65, so no Medicare premium comes out of these accounts (schema 26
        # charges Part B from 65; these tests are about returns and assume no withdrawals).
        taxpayer=PersonPlan(birth_date=date(1980, 1, 1)),
        accounts=(accounts[account],),
        spending=SpendingPlan(annual=D(0), indexed=False),
        assumptions=Assumptions(inflation=D(0), returns={**ZERO, "stocks": D(stocks)}),
    )


def _end(scenario: Scenario, rules: list[TaxRules], account: str = "ira") -> Decimal:
    return project(scenario, rules).rows[-1].end_balances[account]


def test_fixed_return_replaces_the_mix(rules: list[TaxRules]) -> None:
    """100,000 for three years. Mix 100% stocks at 6%: 106,000, 112,360, 119,101.60. Fixed 5%:
    105,000, 110,250, 115,762.50. Fixed 8%: 108,000, 116,640, 125,971.20."""
    assert _end(_saver(None), rules) == D("119101.60")
    assert _end(_saver("0.05"), rules) == D("115762.50")
    assert _end(_saver("0.08"), rules) == D("125971.20")


def test_a_fixed_return_of_zero_is_a_return_of_zero(rules: list[TaxRules]) -> None:
    assert _end(_saver("0"), rules) == D("100000.00")


def test_fixed_return_applies_to_cash_too(rules: list[TaxRules]) -> None:
    assert _end(_saver("0.05", account="cash"), rules, "cash") == D("115762.50")


def test_fixed_return_holds_on_a_market_path(rules: list[TaxRules]) -> None:
    """On a path whose stocks return 20% a year the unpinned account would reach 172,800 (1.2^3);
    the pinned one is untouched by the path."""
    path = YearlyPath("test", 2026, ({**ZERO, "stocks": D("0.20")},) * 3)
    assert project(_saver(None), rules, returns=path).rows[-1].end_balances["ira"] == D("172800.00")
    assert project(_saver("0.05"), rules, returns=path).rows[-1].end_balances["ira"] == D(
        "115762.50"
    )


def test_mix_returns_rate_prefers_the_fixed_return() -> None:
    from planner_engine.markets.returns import FixedReturnPath

    acct = TraditionalIra(id="ira", balance=D(1))
    path = FixedReturnPath({**ZERO, "stocks": D("0.10")})
    mixes = {"ira": {"stocks": D(1)}}
    assert MixReturns(path, mixes).rate(2026, acct) == D("0.10")
    assert MixReturns(path, mixes, fixed={"ira": D("0.03")}).rate(2026, acct) == D("0.03")
    assert MixReturns(path, mixes, fixed={"other": D("0.03")}).rate(2026, acct) == D("0.10")


def test_fixed_return_validation() -> None:
    with pytest.raises(ValidationError):
        AccountPlan(
            account=TraditionalIra(id="ira", balance=D(1)),
            asset_mix={"stocks": D(1)},
            return_override=D("0.6"),
        )
    with pytest.raises(ValidationError, match="own assumption return"):
        AccountPlan(
            account=AlternativeAccount.model_validate(
                {"id": "gold", "preset": "gold", "balance": D(1), "cost_basis": D(1)}
            ),
            return_override=D("0.05"),
        )
