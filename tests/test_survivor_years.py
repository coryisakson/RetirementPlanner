"""Step 11 survivor years in the projection, net to heirs, and the no-death regression.

Rules: the 2026 tables carried forward at 0% inflation, so each year's brackets equal 2026's
(MFJ 10% to $24,800, single 10% to $12,400). Death is at the end of the death year: a joint return
that year (IRC 6013(a)(2)), then single, or qualifying surviving spouse for the 2 years after
with a dependent child (IRC 2(a)(1)).
"""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_api.sample import sample_scenario
from planner_engine.accounts import CashAccount, TaxableAccount, TraditionalIra
from planner_engine.inheritance import EstatePlan, Heir
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.projection.run import _to_survivor
from planner_engine.projection.social_security import benefit_for_year
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.rules.projection import project_rules
from premium_off import premiums_excluded
from regression_fixture import untaxed_sample

ROOT = Path(__file__).resolve().parents[1]
D = Decimal
FLAT = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def couple(**estate: Any) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2040,
        filing_status=FilingStatus.MFJ,
        taxpayer=PersonPlan(birth_date=date(1960, 2, 2), death_year=2030),
        spouse=PersonPlan(birth_date=date(1975, 5, 5)),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(20000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(600000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(40000), indexed=False),
        assumptions=Assumptions(inflation=D(0), returns=dict(FLAT)),
        estate=EstatePlan(
            heirs=(Heir(id="kid", relationship="child", birth_date=date(2000, 1, 1)),),
            **estate,
        ),
    )


def test_filing_status_switches_after_the_death_year(rules: list[TaxRules]) -> None:
    r = project(couple(), rules)
    status = {row.year: row.filing_status for row in r.rows}
    assert status[2030] == FilingStatus.MFJ and status[2031] == FilingStatus.SINGLE
    assert r.rows[-1].deceased == ("taxpayer",)
    # Single brackets the year after the death: the 12% bracket starts at 12,400, not 24,800.
    edges = {row.year: {t.key: t.amount for t in row.thresholds} for row in r.rows}
    assert edges[2030]["bracket_12"] == D(24800) and edges[2031]["bracket_12"] == D(12400)
    qss = project(couple(survivor_dependent_child=True), rules)
    status = {row.year: row.filing_status for row in qss.rows}
    assert [status[y] for y in (2030, 2031, 2032, 2033)] == [
        FilingStatus.MFJ,
        FilingStatus.QSS,
        FilingStatus.QSS,
        FilingStatus.SINGLE,
    ]


def test_spouse_treats_as_own_vs_inherited_ira(rules: list[TaxRules]) -> None:
    """The survivor (born 1975-05-05) is 55-56 in 2031: drawing the IRA to live on.
    Treated as own: under 59½, so the 10% additional tax applies (IRC 72(t)(1)); RMDs only from
    the survivor's own first RMD year (born 1975: 75, in 2050). Inherited IRA: penalty-free
    (death, 72(t)(2)(A)(ii)); RMDs from 2035, the year the deceased (born 1960-02-02,
    applicable age 75) would have reached 75, at the survivor's Single Life Table entry (age 60
    in 2035: 27.1)."""
    own = {row.year: row for row in project(couple(), rules).rows}
    inherited = {
        row.year: row for row in project(couple(spouse_election="inherited_ira"), rules).rows
    }
    assert own[2031].additional_tax > 0 and inherited[2031].additional_tax == 0
    assert own[2035].rmd_required == 0
    prior = inherited[2034].end_balances["ira"]
    expected = (prior / D("27.1")).quantize(D("0.01"), rounding="ROUND_UP")
    assert inherited[2035].rmd_required == expected
    assert inherited[2034].rmd_required == 0


def test_taxable_account_basis_steps_up_for_the_spouse() -> None:
    a = TaxableAccount(id="brk", balance=D(300000), cost_basis=D(100000))
    b = _to_survivor(a, "spouse", date(1960, 2, 2), 2030, False)
    assert (b.owner, b.cost_basis, b.balance) == ("spouse", D(300000), D(300000))


def test_survivor_social_security_is_the_larger_benefit(rules: list[TaxRules]) -> None:
    data = sample_scenario()
    data["taxpayer"]["death_year"] = 2050
    data["spouse"]["death_year"] = 2055
    r = project(Scenario.model_validate(data), rules)
    rows = {row.year: row for row in r.rows}
    assert rows[2050].survivor_benefit == 0 and rows[2051].survivor_benefit > 0
    # Alex's PIA (3,200, claimed at 67, FRA 67: factor 1) exceeds Sam's own reduced benefit, and
    # Sam (80) is past the widow(er) FRA: Sam receives what Alex would have, 12 months.
    alex = benefit_for_year(
        "taxpayer", 2051, 2026, D("0.025"), birth_date=date(1968, 3, 15),
        pia_monthly=D(3200), claim_years=67, claim_months=0, current_monthly_benefit=None,
        rules=project_rules(rules[0], 2051, D("0.025")),
    )  # fmt: skip
    assert rows[2051].income.social_security == alex.monthly * 12
    assert r.end_year == 2055 and r.summary.deaths == {"taxpayer": 2050, "spouse": 2055}


def test_net_to_heirs_sample_and_roth_conversions(rules: list[TaxRules]) -> None:
    """The sample with deaths in 2050 and 2055: the estate passes to the two children; pre-tax
    money is taxed at their rates under the 10-year rule with annual RMDs (Sam was past the RBD),
    Roth money is tax-free. Converting to the 24% bracket leaves no pre-tax money: no tax on the
    heirs (but less to pass on in this sample, since the conversions are taxed at 22-24%)."""
    data = sample_scenario()
    data["taxpayer"]["death_year"] = 2050
    data["spouse"]["death_year"] = 2055
    with premiums_excluded():  # the pinned story was written before premiums were charged (26)
        r = project(Scenario.model_validate(data), rules)
        inh = r.inheritance
        assert inh is not None and not inh.blocked
        s = r.summary
        assert s.net_to_heirs is not None and s.tax_on_heirs is not None and s.gross_estate
        assert s.gross_estate == s.net_to_heirs + s.tax_on_heirs + inh.debts
        assert s.tax_on_heirs > 0
        final = inh.events[-1]
        pretax = [a for h in final.heirs for a in h.accounts if a.kind == "pretax"]
        assert pretax and all(a.rule == "ten_year_annual_rmd" for a in pretax)
        data["strategy"]["roth_conversion"] = {"kind": "fill_to_bracket", "ceiling": "bracket_24"}
        c = project(Scenario.model_validate(data), rules).summary
        assert c.tax_on_heirs == 0 and c.net_to_heirs is not None
    # With the sample's ACA and Medicare premiums charged, the pre-tax money is spent before the
    # last death: the estate is smaller, the heirs owe no income tax on it, and the identity holds.
    data["strategy"]["roth_conversion"] = {"kind": "none"}
    charged = project(Scenario.model_validate(data), rules)
    cs = charged.summary
    assert charged.inheritance is not None and not charged.inheritance.blocked
    assert cs.net_to_heirs is not None and cs.tax_on_heirs is not None and cs.gross_estate
    assert cs.gross_estate == cs.net_to_heirs + cs.tax_on_heirs + charged.inheritance.debts
    assert cs.gross_estate < s.gross_estate
    assert cs.lifetime_health_premiums > 0


def test_no_heirs_no_net_to_heirs(rules: list[TaxRules]) -> None:
    s = couple().model_copy(update={"estate": EstatePlan()})
    r = project(s, rules)
    assert r.inheritance is None and r.summary.net_to_heirs is None


def test_italian_death_location_blocks_only_net_to_heirs(rules: list[TaxRules]) -> None:
    """A death while living in Sulmona needs the (unverified) Italian succession tax: the
    projection still runs, the net-to-heirs figures are None and the blocked value is named."""
    data = sample_scenario()
    data["taxpayer"]["death_year"] = 2030
    data["spouse"]["death_year"] = 2031
    data["location_timeline"] = [{"location_id": "it-sulmona", "start_year": 2029}]
    r = project(Scenario.model_validate(data), rules)
    assert r.inheritance is not None
    assert any("it-sulmona.inheritance" in b for b in r.inheritance.blocked)
    assert r.summary.net_to_heirs is None and r.summary.tax_on_heirs is None


# --- regression: plans without deaths project exactly as before step 11 ------------------------

FIXTURE = ROOT / "tests" / "fixtures" / "pre11_sample.json"
SUMMARY_KEYS = [
    "years", "lifetime_federal_tax", "lifetime_additional_tax", "shortfall_years",
    "first_rmd_year", "social_security_start", "ending_balance", "ending_balance_real",
    "lifetime_aca_credit", "lifetime_aca_cliff_loss", "lifetime_irmaa_surcharge",
    "lifetime_cliff_costs", "near_cliff_years", "strategy", "lifetime_conversions",
    "lifetime_qcds", "ending_pretax_balance", "after_tax_ending_balance", "score",
    "lifetime_local_tax", "lifetime_us_and_local_tax",
]  # fmt: skip
ROW_KEYS = [
    "year", "agi", "taxable_income", "federal_tax", "withdrawals_total", "conversions",
    "spending", "shortfall", "end_balances", "end_total", "local_tax", "rmd_required",
]  # fmt: skip


def _fingerprint(data: dict[str, Any], rules: list[TaxRules]) -> dict[str, Any]:
    r = project(Scenario.model_validate(data), rules).model_dump(mode="json")
    return {
        "summary": {k: r["summary"][k] for k in SUMMARY_KEYS},
        "rows": [
            {
                **{k: row[k] for k in ROW_KEYS},
                "cliff_cost": row["cliffs"]["cliff_cost"],
                "social_security": row["income"]["social_security"],
            }
            for row in r["rows"]
        ],
    }


def test_no_death_plans_reproduce_pre_step_11_results(rules: list[TaxRules]) -> None:
    """`pre11_sample.json` was written by the engine at commit c6103b6 (before step 11) for the
    sample, the sample with conversions to 22%, and the sample in Stuttgart from 2031. The
    sample now has heirs but no death years: every number is unchanged. `untaxed_sample` keeps
    the years before a timeline entry untaxed, as they were when the fixture was written."""
    expected = json.loads(FIXTURE.read_text())
    conv = untaxed_sample()
    conv["strategy"]["roth_conversion"] = {"kind": "fill_to_bracket", "ceiling": "bracket_22"}
    stuttgart = untaxed_sample()
    stuttgart["location_timeline"] = [{"location_id": "de-stuttgart", "start_year": 2031}]
    with premiums_excluded():  # pinned before premiums were charged to cash (schema 26)
        got = {
            "sample": _fingerprint(untaxed_sample(), rules),
            "sample_conversions_22": _fingerprint(conv, rules),
            "sample_stuttgart_2031": _fingerprint(stuttgart, rules),
        }
    assert got == expected
