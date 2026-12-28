"""Lever analysis: run the engine on candidate plans and rank them against the scenario as it is.

Every candidate is the scenario with one change (a lever), run through `project`. Savings are
the baseline score minus the candidate's score (`ProjectionSummary.score`). Only candidates the
engine actually ran can be recommended; a lever that does not apply (no IRA for QCDs, no years
before RMDs left) is listed with the reason and never recommended. A candidate with more
shortfall years than the baseline, or whose after-tax ending balance falls by more than the tax
it saves (`trade_off`), is ranked but not recommended.

Social Security claiming comparison: every whole claim age from 62 to 70 for each person with a
PIA (both people for a couple: 81 runs), ranked by after-tax ending balance in start-year
dollars, since more benefits also mean more tax.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from itertools import product
from typing import Any, Protocol

from planner_engine.accounts.models import EmployerPlan, TraditionalIra
from planner_engine.projection.models import (
    SS_EARLY_LOCKED,
    SS_OFF,
    BudgetYear,
    FeieClaim,
    ProjectionSummary,
    Scenario,
)
from planner_engine.projection.run import RuleBook, project_fixed
from planner_engine.projection.social_security import benefit_for_year
from planner_engine.projection.strategy import aca_cap, describe
from planner_engine.recommend.search import OBJECTIVE, resolved
from planner_engine.rules.models import TaxRules
from planner_engine.strategies.models import (
    BracketCeiling,
    RothConversionPlan,
    StrategyPlan,
    Threshold,
    WithdrawalStrategy,
)
from planner_engine.tax.common import ZERO, Frozen

CLAIM_AGES = tuple(range(62, 71))


class LeverRow(Frozen):
    lever: str  # group: roth_conversion, qcd, draw_pretax_earlier, withdrawal_order, ...
    label: str
    description: str
    ran: bool
    not_applicable: str | None = None
    score: Decimal | None = None
    savings: Decimal | None = None  # baseline score - this score (positive = better)
    tax_change: Decimal | None = None  # lifetime federal tax vs baseline
    cliff_change: Decimal | None = None  # IRMAA - ACA credit vs baseline
    lifetime_federal_tax: Decimal | None = None
    lifetime_cliff_costs: Decimal | None = None
    ending_balance: Decimal | None = None
    after_tax_ending_balance: Decimal | None = None
    shortfall_years: int | None = None
    feasible: bool = False  # no more shortfall years than the baseline
    # The after-tax ending balance falls by more than the tax saved (e.g. large conversions
    # paying tax early): ranked, but not recommended.
    trade_off: bool = False
    strategy: StrategyPlan | None = None
    claim_ages: dict[str, int] | None = None
    # Mortgage levers: interest paid and ending net worth (balances - mortgage left - terminal
    # tax) against the plan; the net worth change nets interest saved against growth forgone.
    mortgage_interest_change: Decimal | None = None
    net_worth_change: Decimal | None = None
    local_tax_change: Decimal | None = None
    # Step 11: net to heirs after all tax, and the change against the plan (None: no heirs).
    net_to_heirs: Decimal | None = None
    net_to_heirs_change: Decimal | None = None
    tax_on_heirs_change: Decimal | None = None
    # Major-costs S9 (D3): the lever's lifetime budget lines (nominal; the five cost buckets
    # come from `cost_buckets`) and income tax federal + local - foreign credit.
    lifetime_budget: BudgetYear | None = None
    lifetime_us_and_local_tax: Decimal | None = None


class Recommendation(Frozen):
    label: str
    reason: str
    runner_up: str | None
    score_gap: Decimal | None


class LeverAnalysis(Frozen):
    objective: str
    baseline_label: str
    baseline_score: Decimal
    baseline_federal_tax: Decimal
    baseline_cliff_costs: Decimal
    rows: tuple[LeverRow, ...]  # ran rows ranked best first, then the levers that do not apply
    recommendation: Recommendation | None
    reason: str
    input_snapshot: dict[str, Any]
    input_hash: str
    baseline_budget: BudgetYear | None = None  # S9: the plan's lifetime budget lines


class ClaimingRow(Frozen):
    claim_ages: dict[str, int]
    score: Decimal
    lifetime_federal_tax: Decimal
    lifetime_cliff_costs: Decimal
    lifetime_social_security: Decimal
    ending_balance: Decimal
    after_tax_ending_balance: Decimal
    after_tax_ending_real: Decimal
    shortfall_years: int


class ClaimingComparison(Frozen):
    ranked_by: str
    rows: tuple[ClaimingRow, ...]  # best first
    best: dict[str, int] | None
    current: dict[str, int]
    reason: str
    input_hash: str


def snapshot(scenario: Scenario) -> tuple[dict[str, Any], str]:
    data = scenario.model_dump(mode="json")
    text = json.dumps(data, sort_keys=True, separators=(",", ":"))
    return data, hashlib.sha256(text.encode()).hexdigest()


def _cliff_net(s: ProjectionSummary) -> Decimal:
    return s.lifetime_irmaa_surcharge - s.lifetime_aca_credit


# --- evaluating the candidates ------------------------------------------------------------------
# The candidate projections are independent, so the caller may supply a map that runs them
# concurrently (the API's process pool). It must return one result per scenario in the order
# given; the default runs them one after another in this process. `fn` is a module-level
# function so it pickles. The engine itself does no I/O and starts no processes.

type Projector[T] = Callable[[Scenario, Sequence[TaxRules]], T]


class ProjectionMap(Protocol):
    def __call__[T](
        self, fn: Projector[T], scenarios: Sequence[Scenario], verified_rules: Sequence[TaxRules]
    ) -> list[T]: ...


def serial_map[T](
    fn: Projector[T], scenarios: Sequence[Scenario], verified_rules: Sequence[TaxRules]
) -> list[T]:
    return [fn(s, verified_rules) for s in scenarios]


def lever_summary(scenario: Scenario, verified_rules: Sequence[TaxRules]) -> ProjectionSummary:
    """What a lever row needs from one run (small, so it is cheap to send between processes)."""
    return project_fixed(scenario, verified_rules).summary


@dataclass(frozen=True)
class ClaimRun:
    summary: ProjectionSummary
    deflator: Decimal  # the last year's
    lifetime_social_security: Decimal


def claim_run(scenario: Scenario, verified_rules: Sequence[TaxRules]) -> ClaimRun:
    r = project_fixed(scenario, verified_rules)
    return ClaimRun(
        summary=r.summary,
        deflator=r.rows[-1].deflator,
        lifetime_social_security=sum((x.income.social_security for x in r.rows), ZERO),
    )


def _candidates(scenario: Scenario) -> list[tuple[str, str, str, Scenario | None, str | None]]:
    """(lever, label, description, scenario or None, reason it does not apply)."""
    s = scenario.strategy
    out: list[tuple[str, str, str, Scenario | None, str | None]] = []

    def with_strategy(strategy: StrategyPlan) -> Scenario:
        return scenario.model_copy(update={"strategy": strategy})

    accounts = [p.account for p in scenario.accounts]
    pretax = [a for a in accounts if isinstance(a, (TraditionalIra, EmployerPlan))]
    conv_na = None if pretax else "no pre-tax accounts to convert"
    convs: list[tuple[str, RothConversionPlan]] = [
        (
            "Convert $25,000/yr (today's $) before RMDs",
            RothConversionPlan(kind="fixed", amount=Decimal(25000)),
        ),
        (
            "Convert $50,000/yr (today's $) before RMDs",
            RothConversionPlan(kind="fixed", amount=Decimal(50000)),
        ),
    ]
    ceilings: tuple[BracketCeiling, ...] = ("bracket_12", "bracket_22", "bracket_24")
    for c in ceilings:
        convs.append(
            (
                f"Convert to the top of the {c.removeprefix('bracket_')}% bracket before RMDs",
                RothConversionPlan(kind="fill_to_bracket", ceiling=c),
            )
        )
    thresholds: list[tuple[Threshold, str, bool]] = [
        ("irmaa_tier_1", "Convert up to the last dollar under IRMAA tier 1", True),
        (
            "aca_cliff",
            "Convert up to the ACA subsidy cliff in ACA years",
            any(c.kind == "aca" for c in scenario.health.coverage),
        ),
        (
            "medicaid",
            "Convert up to the Medicaid line in Medicaid years",
            scenario.location is not None and scenario.location.medicaid_expansion.value is True,
        ),
    ]
    for t, label, applies in thresholds:
        if applies:
            convs.append((label, RothConversionPlan(kind="fill_to_threshold", threshold=t)))
        else:
            out.append(("roth_conversion", label, "", None, "no ACA or Medicaid years in the plan"))
    if s.roth_conversion.kind != "none":
        out.append(
            (
                "roth_conversion",
                "No Roth conversions",
                "the scenario's conversions switched off",
                with_strategy(s.model_copy(update={"roth_conversion": RothConversionPlan()})),
                None,
            )
        )
    for label, plan in convs:
        out.append(
            (
                "roth_conversion",
                label,
                "pre-tax to the owner's Roth IRA after RMDs; ordinary income, 5-year layer",
                with_strategy(s.model_copy(update={"roth_conversion": plan}))
                if not conv_na
                else None,
                conv_na,
            )
        )

    # Step 11: keep converting after RMDs start, so less pre-tax money is left for the heirs'
    # 10-year rule (taxed at their own rates) and more passes as tax-free Roth.
    heirs_na = (
        conv_na
        if conv_na
        else (None if scenario.estate.heirs else "no heirs entered (Estate: heirs)")
    )
    for c in ("bracket_22", "bracket_24"):
        out.append(
            (
                "heirs",
                f"Convert more now to cut heirs' 10-year tax: to the top of the "
                f"{c.removeprefix('bracket_')}% bracket every year to the end",
                "conversions continue after RMDs start; compare net to heirs after all tax",
                with_strategy(
                    s.model_copy(
                        update={
                            "roth_conversion": RothConversionPlan(
                                kind="fill_to_bracket",
                                ceiling=c,
                                end_year=scenario.horizon_end,
                            )
                        }
                    )
                )
                if heirs_na is None
                else None,
                heirs_na,
            )
        )

    has_ira = any(isinstance(a, TraditionalIra) for a in accounts)
    if s.use_qcd:
        qcd_na: str | None = "QCDs are already on"
    elif not s.charitable_giving:
        qcd_na = "no charitable giving entered (Strategy: charitable giving)"
    elif not has_ira:
        qcd_na = "QCDs come only from IRAs (roll a 401(k) to an IRA first)"
    else:
        qcd_na = None
    out.append(
        (
            "qcd",
            "Give through QCDs from 70½",
            "the giving inside spending paid from IRAs: counts toward the RMD, out of AGI",
            with_strategy(s.model_copy(update={"use_qcd": True})) if qcd_na is None else None,
            qcd_na,
        )
    )

    out.extend(_mortgage_candidates(scenario))
    out.extend(_feie_candidates(scenario))

    for c in ("bracket_12", "bracket_22"):
        out.append(
            (
                "draw_pretax_earlier",
                f"Draw pre-tax to the top of the {c.removeprefix('bracket_')}% bracket before RMDs",
                "bracket fill past the need in years without RMDs (surplus to taxable/cash)",
                with_strategy(
                    s.model_copy(
                        update={
                            "withdrawal": WithdrawalStrategy(
                                kind="bracket_fill",
                                ceiling=c,
                                fill_beyond_need=True,
                            )
                        }
                    )
                ),
                None,
            )
        )
    orders: list[tuple[str, WithdrawalStrategy]] = [
        (
            "Bracket fill to the 12% top (need only)",
            WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_12"),
        ),
        (
            "Bracket fill to the deduction + 0% gains",
            WithdrawalStrategy(kind="bracket_fill", ceiling="deduction"),
        ),
        ("Proportional withdrawals", WithdrawalStrategy(kind="proportional")),
        ("401(k) bridge: pre-tax first", WithdrawalStrategy(kind="pretax_first")),
        ("Baseline order (brokerage bridge)", WithdrawalStrategy(kind="baseline")),
    ]
    out.extend(_cap_candidates(scenario))
    for label, w in orders:
        if w == s.withdrawal:
            continue
        out.append(
            (
                "withdrawal_order",
                label,
                "which accounts pay the spending",
                with_strategy(s.model_copy(update={"withdrawal": w})),
                None,
            )
        )
    out.append(
        (
            "ltcg_harvest",
            "0% gains harvest off" if s.ltcg_harvest else "Harvest gains in the 0% bracket",
            "sell and buy back while the year's tax and cliffs do not change",
            with_strategy(s.model_copy(update={"ltcg_harvest": not s.ltcg_harvest})),
            None,
        )
    )

    people = scenario.people
    for owner, p in people.items():
        ss = p.social_security
        who = p.name or owner
        if scenario.never_claim_social_security or scenario.ss_claim_early_reinvest:
            na = SS_OFF if scenario.never_claim_social_security else SS_EARLY_LOCKED
            out.append(("delay_social_security", f"{who}: claim at 70", "", None, na))
            continue
        if ss is None or ss.pia_monthly is None:
            out.append(
                (
                    "delay_social_security",
                    f"{who}: claim at 70",
                    "",
                    None,
                    "no PIA entered (already claiming or none)",
                )
            )
            continue
        for age in (67, 70):
            if ss.claim_age_years >= age:
                continue
            new_ss = ss.model_copy(update={"claim_age_years": age, "claim_age_months": 0})
            key = "taxpayer" if owner == "taxpayer" else "spouse"
            out.append(
                (
                    "delay_social_security",
                    f"{who}: claim Social Security at {age}",
                    f"instead of {ss.claim_age_years}",
                    scenario.model_copy(
                        update={key: p.model_copy(update={"social_security": new_ss})}
                    ),
                    None,
                )
            )
    return out


def _cap_candidates(
    scenario: Scenario,
) -> list[tuple[str, str, str, Scenario | None, str | None]]:
    """Stay under an ACA MAGI cap with cap-fill withdrawals: the plan's own cap when it has one,
    else the 400% subsidy cliff and the 250% CSR line, each with the plan's near-cliff margin as
    the safety buffer."""
    s = scenario.strategy
    description = "cash and Roth first; taxable and pre-tax only up to the cap, in ACA years"
    if not any(c.kind == "aca" for c in scenario.health.coverage):
        no_years = "no ACA years in the plan"
        return [("withdrawal_order", "Stay under an ACA cap", description, None, no_years)]
    buffer = int(scenario.health.near_cliff_margin)
    own = aca_cap(s)
    caps = [own] if own is not None else [(400, buffer), (250, buffer)]
    out: list[tuple[str, str, str, Scenario | None, str | None]] = []
    for pct, margin in caps:
        w = WithdrawalStrategy(kind="cap_fill", magi_cap_fpl_pct=pct, magi_buffer_usd=margin)
        out.append(
            (
                "withdrawal_order",
                f"Stay under your ACA cap: {pct}% of the poverty line"
                + (f" less ${margin:,}" if margin else ""),
                description,
                scenario.model_copy(update={"strategy": s.model_copy(update={"withdrawal": w})}),
                None,
            )
        )
    return out


def _mortgage_candidates(
    scenario: Scenario,
) -> list[tuple[str, str, str, Scenario | None, str | None]]:
    """Keep / accelerate / pay off next year from each kind of account (BRIEF 3.3 item 3)."""
    m = scenario.mortgage
    if m is None or m.balance <= 0:
        return [("mortgage", "Mortgage payoff", "", None, "no mortgage entered")]
    out: list[tuple[str, str, str, Scenario | None, str | None]] = []

    def with_mortgage(**update: Any) -> Scenario:
        assert m is not None
        return scenario.model_copy(update={"mortgage": m.model_copy(update=update)})

    if m.policy != "keep":
        out.append(
            (
                "mortgage",
                "Keep the mortgage (contract payments)",
                "no extra principal, no payoff",
                with_mortgage(policy="keep", extra_monthly=ZERO, payoff_year=None),
                None,
            )
        )
    for extra in (Decimal(500), Decimal(1000)):
        out.append(
            (
                "mortgage",
                f"Prepay ${extra:,.0f}/month of principal",
                "less interest, less interest deduction, and growth forgone on the extra",
                with_mortgage(policy="accelerate", extra_monthly=extra),
                None,
            )
        )
    year = scenario.start_year + 1
    sources: dict[str, str] = {}
    for p in scenario.accounts:
        a = p.account
        if isinstance(a, (TraditionalIra, EmployerPlan)) and "pre-tax" not in sources:
            sources["pre-tax"] = a.id
        elif a.kind == "taxable" and "brokerage" not in sources:
            sources["brokerage"] = a.id
        elif a.kind == "cash" and "cash" not in sources:
            sources["cash"] = a.id
    for kind, aid in sources.items():
        out.append(
            (
                "mortgage",
                f"Pay off the mortgage in {year} from {kind} ({aid})",
                "the withdrawal's tax, AGI and cliff effects count; the payoff money stops growing",
                with_mortgage(policy="payoff", payoff_year=year, payoff_account_id=aid),
                None,
            )
        )
    return out


def _feie_candidates(
    scenario: Scenario,
) -> list[tuple[str, str, str, Scenario | None, str | None]]:
    """The FEIE box of each person on each timeline segment abroad, flipped (on <-> off).

    Ranked like every lever: recommended only when the run's score is lower. In a high-tax
    country the foreign tax credit often removes the US tax on wages anyway, and FEIE excludes
    nothing for a person without wages abroad, so "claim" can save $0 or cost money."""
    by_id = {p.id: p for p in scenario.locations}
    out: list[tuple[str, str, str, Scenario | None, str | None]] = []
    for i, seg in enumerate(scenario.location_timeline):
        profile = by_id[seg.location_id]
        if profile.us_resident:
            continue
        for owner, p in scenario.people.items():
            claim = seg.feie.get(owner) or FeieClaim()
            on = not claim.claim_feie
            flipped = seg.model_copy(
                update={"feie": {**seg.feie, owner: claim.model_copy(update={"claim_feie": on})}}
            )
            timeline = list(scenario.location_timeline)
            timeline[i] = flipped
            who = p.name or owner
            out.append(
                (
                    "feie",
                    f"{who}: {'claim' if on else 'stop claiming'} the foreign earned income "
                    f"exclusion at {profile.name or profile.id} from {seg.start_year}",
                    "Form 2555 on wages earned abroad only (not pensions, withdrawals, Social "
                    "Security or investment income); no foreign tax credit on excluded wages",
                    scenario.model_copy(update={"location_timeline": tuple(timeline)}),
                    None,
                )
            )
    if not out:
        out.append(
            ("feie", "Claim the foreign earned income exclusion", "", None, "no years abroad")
        )
    return out


def analyze_levers(
    scenario: Scenario,
    verified_rules: Sequence[TaxRules],
    parallel_map: ProjectionMap | None = None,
) -> LeverAnalysis:
    data, digest = snapshot(scenario)
    base_scenario = resolved(scenario, verified_rules)
    b = project_fixed(base_scenario, verified_rules).summary
    skipped: list[LeverRow] = []
    to_run: list[tuple[str, str, str, Scenario]] = []
    seen: set[str] = set()
    for lever, label, description, cand, na in _candidates(base_scenario):
        if cand is None:
            skipped.append(
                LeverRow(
                    lever=lever, label=label, description=description, ran=False, not_applicable=na
                )
            )
            continue
        key = json.dumps(cand.model_dump(mode="json"), sort_keys=True)
        if key in seen:
            continue
        seen.add(key)
        to_run.append((lever, label, description, cand))
    summaries = (parallel_map or serial_map)(
        lever_summary, [c for _, _, _, c in to_run], verified_rules
    )
    rows: list[LeverRow] = []
    for (lever, label, description, cand), s in zip(to_run, summaries, strict=True):
        rows.append(
            LeverRow(
                lever=lever,
                label=label,
                description=description or describe(cand.strategy),
                ran=True,
                score=s.score,
                savings=b.score - s.score,
                tax_change=s.lifetime_federal_tax - b.lifetime_federal_tax,
                cliff_change=_cliff_net(s) - _cliff_net(b),
                lifetime_federal_tax=s.lifetime_federal_tax,
                lifetime_cliff_costs=s.lifetime_cliff_costs,
                ending_balance=s.ending_balance,
                after_tax_ending_balance=s.after_tax_ending_balance,
                shortfall_years=len(s.shortfall_years),
                feasible=len(s.shortfall_years) <= len(b.shortfall_years),
                trade_off=(s.after_tax_ending_balance - b.after_tax_ending_balance)
                < -(b.score - s.score),
                strategy=cand.strategy,
                claim_ages={
                    o: p.social_security.claim_age_years
                    for o, p in cand.people.items()
                    if p.social_security is not None and p.social_security.pia_monthly is not None
                },
                mortgage_interest_change=s.lifetime_mortgage_interest
                - b.lifetime_mortgage_interest,
                net_worth_change=s.after_tax_ending_balance - b.after_tax_ending_balance,
                local_tax_change=s.lifetime_local_tax - b.lifetime_local_tax,
                net_to_heirs=s.net_to_heirs,
                net_to_heirs_change=s.net_to_heirs - b.net_to_heirs
                if s.net_to_heirs is not None and b.net_to_heirs is not None
                else None,
                tax_on_heirs_change=s.tax_on_heirs - b.tax_on_heirs
                if s.tax_on_heirs is not None and b.tax_on_heirs is not None
                else None,
                lifetime_budget=s.lifetime_budget,
                lifetime_us_and_local_tax=s.lifetime_us_and_local_tax,
            )
        )
    rows.sort(key=lambda x: (not x.feasible, -(x.savings or ZERO), x.label))
    good = [x for x in rows if x.feasible and not x.trade_off and (x.savings or ZERO) > 0]
    rec: Recommendation | None = None
    if good:
        best = good[0]
        runner = next((x for x in rows if x is not best and x.feasible and not x.trade_off), None)
        gap = (best.savings or ZERO) - (runner.savings or ZERO) if runner is not None else None
        assert best.tax_change is not None and best.cliff_change is not None
        why = (
            f"{best.label}: lowers lifetime tax + income-cliff effect by ${best.savings:,.0f} "
            f"against the plan as entered (federal tax {best.tax_change:+,.0f}, "
            f"IRMAA less ACA credit {best.cliff_change:+,.0f}); ending balance "
            f"{(best.ending_balance or ZERO) - b.ending_balance:+,.0f}."
        )
        rec = Recommendation(
            label=best.label,
            reason=why,
            runner_up=runner.label if runner is not None else None,
            score_gap=gap,
        )
        reason = why
    else:
        reason = (
            f"None of the {len(rows)} candidates run lowers the score without adding shortfall "
            "years: keep the plan as entered."
        )
    return LeverAnalysis(
        objective=OBJECTIVE,
        baseline_label=describe(base_scenario.strategy),
        baseline_score=b.score,
        baseline_federal_tax=b.lifetime_federal_tax,
        baseline_cliff_costs=b.lifetime_cliff_costs,
        rows=(*rows, *skipped),
        recommendation=rec,
        reason=reason,
        input_snapshot=data,
        input_hash=digest,
        baseline_budget=b.lifetime_budget,
    )


def compare_claiming(
    scenario: Scenario,
    verified_rules: Sequence[TaxRules],
    ages: Sequence[int] = CLAIM_AGES,
    parallel_map: ProjectionMap | None = None,
) -> ClaimingComparison:
    _, digest = snapshot(scenario)
    base = resolved(scenario, verified_rules)
    locked = base.never_claim_social_security or base.ss_claim_early_reinvest
    people = {
        o: p
        for o, p in base.people.items()
        if p.social_security is not None
        and p.social_security.pia_monthly is not None
        and not locked
    }
    current: dict[str, int] = {
        o: p.social_security.claim_age_years for o, p in people.items() if p.social_security
    }
    combos = [] if locked else list(product(ages, repeat=len(people)))
    candidates: list[Scenario] = []
    for combo in combos:
        update: dict[str, Any] = {}
        for (owner, p), age in zip(people.items(), combo, strict=True):
            assert p.social_security is not None
            ss = p.social_security.model_copy(
                update={"claim_age_years": age, "claim_age_months": 0}
            )
            update[owner] = p.model_copy(update={"social_security": ss})
        candidates.append(base.model_copy(update=update))
    runs = (parallel_map or serial_map)(claim_run, candidates, verified_rules)
    rows: list[ClaimingRow] = []
    for combo, run in zip(combos, runs, strict=True):
        s = run.summary
        rows.append(
            ClaimingRow(
                claim_ages=dict(zip(people, combo, strict=True)),
                score=s.score,
                lifetime_federal_tax=s.lifetime_federal_tax,
                lifetime_cliff_costs=s.lifetime_cliff_costs,
                lifetime_social_security=run.lifetime_social_security,
                ending_balance=s.ending_balance,
                after_tax_ending_balance=s.after_tax_ending_balance,
                after_tax_ending_real=(s.after_tax_ending_balance / run.deflator).quantize(
                    Decimal("0.01")
                ),
                shortfall_years=len(s.shortfall_years),
            )
        )
    rows.sort(key=lambda x: (x.shortfall_years, -x.after_tax_ending_real, x.score))
    best = rows[0].claim_ages if rows else None
    reason = (
        f"Not applicable: {SS_OFF if base.never_claim_social_security else SS_EARLY_LOCKED}."
        if locked
        else "No one has a PIA entered."
        if not rows
        else f"Best of {len(rows)} runs by after-tax ending balance (today's $): "
        + ", ".join(f"{o} at {a}" for o, a in rows[0].claim_ages.items())
        + f" ({rows[0].after_tax_ending_real:,.0f}); lifetime tax "
        + f"{rows[0].lifetime_federal_tax:,.0f}."
    )
    return ClaimingComparison(
        ranked_by="fewest shortfall years, then after-tax ending balance in start-year dollars",
        rows=tuple(rows),
        best=best,
        current=current,
        reason=reason,
        input_hash=digest,
    )


class CumulativeSeries(Frozen):
    owner: str
    name: str
    claim_age: int
    current: bool  # the plan's own claim age
    years: tuple[int, ...]
    cumulative: tuple[Decimal, ...]  # nominal, benefits received to the end of each year
    cumulative_real: tuple[Decimal, ...]  # start-year dollars
    breakeven_vs_62: int | None  # first year this age's total passes claiming at 62


class CumulativeBenefits(Frozen):
    series: tuple[CumulativeSeries, ...]
    note: str


def cumulative_social_security(
    scenario: Scenario, verified_rules: Sequence[TaxRules], ages: Sequence[int] = CLAIM_AGES
) -> CumulativeBenefits:
    """Each person's Social Security received to date for every whole claim age (own benefit,
    gross, before tax; no survivor or spousal benefits). Pure; no projection runs."""
    a = scenario.assumptions
    book = RuleBook(verified_rules, a.inflation)
    years = tuple(range(scenario.start_year, scenario.horizon_end + 1))
    deflators = [(Decimal(1) + a.inflation) ** (y - scenario.start_year) for y in years]
    out: list[CumulativeSeries] = []
    for owner, p in scenario.people.items():
        ss = p.social_security
        if (
            ss is None
            or ss.pia_monthly is None
            or scenario.never_claim_social_security
            or scenario.ss_claim_early_reinvest
        ):
            continue
        by_age: dict[int, tuple[Decimal, ...]] = {}
        for age in ages:
            total = ZERO
            running: list[Decimal] = []
            for y in years:
                b = benefit_for_year(
                    owner,
                    y,
                    scenario.start_year,
                    a.inflation,
                    birth_date=p.birth_date,
                    pia_monthly=ss.pia_monthly,
                    claim_years=age,
                    claim_months=0,
                    current_monthly_benefit=None,
                    rules=book.for_year(y),
                )
                total += b.annual
                running.append(total)
            by_age[age] = tuple(running)
        early = by_age.get(min(ages))
        for age, totals in by_age.items():
            breakeven = None
            if early is not None and age != min(ages):
                breakeven = next(
                    (y for y, t, e in zip(years, totals, early, strict=True) if t > e > 0), None
                )
            out.append(
                CumulativeSeries(
                    owner=owner,
                    name=p.name or owner,
                    claim_age=age,
                    current=age == ss.claim_age_years,
                    years=years,
                    cumulative=totals,
                    cumulative_real=tuple(
                        (t / d).quantize(Decimal("0.01"))
                        for t, d in zip(totals, deflators, strict=True)
                    ),
                    breakeven_vs_62=breakeven,
                )
            )
    return CumulativeBenefits(
        series=tuple(out),
        note="Own retirement benefit, gross (before tax), cost-of-living adjusted with the "
        "inflation assumption; no spousal or survivor benefits and no earnings test. Break-even: "
        f"the first year a later claim's total passes claiming at {min(ages)}.",
    )


__all__ = [
    "ClaimRun",
    "ClaimingComparison",
    "ClaimingRow",
    "CumulativeBenefits",
    "CumulativeSeries",
    "LeverAnalysis",
    "LeverRow",
    "ProjectionMap",
    "Recommendation",
    "analyze_levers",
    "claim_run",
    "compare_claiming",
    "cumulative_social_security",
    "lever_summary",
    "serial_map",
    "snapshot",
]
