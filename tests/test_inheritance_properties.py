"""Step 11 property tests: for any estate, net to heirs <= what they receive, every tax layer is
non-negative, and the estate is conserved: gross = net to heirs + all taxes + debts."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from planner_engine.accounts import (
    CashAccount,
    EmployerPlan,
    Hsa,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.accounts.models import PlanFeatures
from planner_engine.inheritance import EstateContext, EstatePlan, Heir, death_event, summarize
from planner_engine.locations import load_location_dir
from planner_engine.projection.run import RuleBook
from planner_engine.rules import load_rules_file

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
BOOK = RuleBook([load_rules_file(ROOT / "rules" / "2026.yaml")], D("0.02"))
SEEDS = {p.id: p for p in load_location_dir(ROOT / "rules" / "locations")}

money = st.integers(min_value=0, max_value=3_000_000).map(lambda x: D(x))
heir_st = st.builds(
    lambda i, rel, born, income, status, ill: Heir(
        id=f"h{i}",
        relationship=rel,
        birth_date=born,
        income=D(income),
        filing_status=status,
        disabled_or_chronically_ill=ill,
    ),
    st.integers(0, 0),
    st.sampled_from(["child", "grandchild", "sibling", "other"]),
    st.dates(date(1940, 1, 1), date(2025, 12, 31)),
    st.integers(0, 400_000),
    st.sampled_from(["single", "mfj", "hoh"]),
    st.booleans(),
)


@st.composite
def estates(draw: st.DrawFn) -> tuple[EstatePlan, list[object], int, D, D, object, D]:
    n = draw(st.integers(1, 3))
    heirs = tuple(draw(heir_st).model_copy(update={"id": f"h{i}"}) for i in range(n))
    pre, roth, brk, basis, cash, hsa = (draw(money) for _ in range(6))
    plan_pre, plan_after = draw(money), draw(st.integers(0, 100_000).map(D))
    accounts = [
        TraditionalIra(id="ira", balance=pre),
        RothIra(id="roth", contributions=roth, first_contribution_year=2000 if roth else None),
        TaxableAccount(id="brk", balance=brk, cost_basis=min(basis, brk)),
        CashAccount(id="cash", balance=cash),
        Hsa(id="hsa", balance=hsa),
        EmployerPlan(
            id="k",
            pre_tax=plan_pre,
            after_tax_basis=plan_after,
            features=PlanFeatures(allows_after_tax=True),
            separation_year=2020,
        ),
    ]
    year = draw(st.integers(2026, 2045))
    home = draw(st.integers(0, 2_000_000).map(D))
    debts = draw(st.integers(0, 500_000).map(D))
    profile = draw(st.sampled_from([None, SEEDS["de-stuttgart"], SEEDS["us-id-mccall"]]))
    growth = draw(st.sampled_from([D(0), D("0.03"), D("0.07")]))
    policy = draw(st.sampled_from(["even", "back_loaded", "tax_minimizing"]))
    return (
        EstatePlan(heirs=heirs, heir_policy=policy),
        accounts,
        year,
        home,
        debts,
        profile,
        growth,
    )


@settings(max_examples=40, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(estates(), st.dates(date(1930, 1, 1), date(1966, 12, 31)))
def test_conservation_and_bounds(case: tuple, owner_birth: date) -> None:  # type: ignore[type-arg]
    estate, accounts, year, home, debts, profile, growth = case
    ctx = EstateContext(
        estate=estate,
        births={"taxpayer": owner_birth},
        names={},
        rates={a.id: growth for a in accounts},
        rules_for=BOOK.for_year,
        inflation=D("0.02"),
        start_year=2026,
    )
    event, to_spouse = death_event(
        ctx,
        year=year,
        decedents=("taxpayer",),
        survivor=None,
        accounts=accounts,
        home_value=home,
        debts=debts,
        profile=profile,
        usd_per_unit=D("1.0957"),
        dsue=D(0),
    )
    assert to_spouse == []
    gross = sum((a.total for a in accounts), D(0)) + home
    assert event.gross_estate == gross
    assert sum((h.received for h in event.heirs), D(0)) == gross
    for h in event.heirs:
        assert h.estate_tax >= 0 and h.inheritance_tax >= 0 and h.income_tax >= 0
        assert h.debts >= 0
        assert h.net == h.received - h.debts - h.estate_tax - h.inheritance_tax - h.income_tax
        assert h.net <= h.received
    result = summarize([event], estate, D(1))
    assert result is not None
    assert result.net_to_heirs <= result.gross_estate
    assert result.tax_on_heirs >= 0
    assert result.gross_estate == result.net_to_heirs + result.tax_on_heirs + result.debts
    assert result.debts == min(debts, gross)
