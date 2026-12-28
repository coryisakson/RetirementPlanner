"""Roth-conversion optimizer: a per-year conversion schedule that minimizes lifetime tax + cliff
costs (optionally less a weight on the after-tax ending balance) under constraints.

Algorithm (coordinate search over per-year actions, every candidate evaluated by the real
engine, `project_fixed`, over the whole horizon):

1. Reference runs: the plan as entered ("before") and the plan without conversions. A
   constraint the plan without conversions already breaks in a year (RMDs or Social Security
   alone over an IRMAA tier, say) is "unavoidable" there; any other breach makes a candidate
   infeasible, as do more shortfall years than the plan without conversions.
2. Seeds: each fill level in every searched year ("uniform"), no conversions, and the step 9a
   conversion policies (fixed $25k/$50k, fill to the 12/22/24% tops, to IRMAA tier 1, and the
   plan's own policy), each run with the same limits and years. A seed's realized amounts become
   a fixed-amount schedule, which reproduces its projection exactly (the engine is
   deterministic), so the search starts from the best seed and can never end worse than it.
3. Coordinate passes: for each searched year in order, try every action (no conversion, each
   fill level, half the current amount) with the other years unchanged, and keep the best one
   that is feasible and lowers the objective by at least $1. Repeat until a pass changes
   nothing or `max_passes` is reached.
4. Joint search (when asked): the uniform seeds run for every Social Security claim-age pair
   (`claim_ages` per person with a PIA) and withdrawal policy (the 9a orders); the plan's own
   settings and the best other setting go through steps 2-3.
5. The best schedule's realized amounts become the plan ("apply to plan"), with the limits kept
   as a safety cap; it is run once more and checked year by year (`optimize.verify`).

Every year's action is turned into an amount by the step itself: the largest whole-dollar
conversion that keeps each limit's metric at or under its limit once the withdrawals paying the
conversion's tax are counted (`step_year`), so each candidate meets the limits by construction;
the full-horizon check catches effects on later years (e.g. the tax paid from taxable money
leaving later years to draw more pre-tax money).

Limits: a local search, not a global optimum. Amounts are fill levels (bracket tops, the most
the limits allow), half steps from those, and the 9a seeds' amounts; a schedule between them
is not tried. The budget is `max_evaluations` engine runs (deterministic); a caller can also
pass `should_stop` (e.g. a wall clock): either sets `truncated`. Returns are fixed (one return
path); no Monte Carlo.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from decimal import Decimal
from itertools import product
from typing import Any, Literal

from planner_engine.accounts.models import EmployerPlan, TraditionalIra
from planner_engine.accounts.money import ZERO, cents
from planner_engine.optimize.models import (
    Breach,
    Candidate,
    OptimizerRequest,
    OptimizerResult,
    ScheduleYear,
)
from planner_engine.optimize.verify import (
    breaches,
    mark_unavoidable,
    ordinary_taxable_income,
    year_limits,
)
from planner_engine.projection.models import SS_EARLY_LOCKED, SS_OFF, ProjectionResult, Scenario
from planner_engine.projection.run import RuleBook, project_fixed
from planner_engine.projection.strategy import describe_limits, first_rmd_years
from planner_engine.recommend.levers import snapshot
from planner_engine.recommend.search import candidate_withdrawals, resolved
from planner_engine.rules.models import TaxRules
from planner_engine.strategies.models import (
    CEILING_LABELS,
    BracketCeiling,
    FillLevel,
    RothConversionPlan,
    WithdrawalStrategy,
)
from planner_engine.tax.common import Frozen

OBJECTIVE = (
    "(1 - w) x (lifetime federal tax + IRMAA surcharges - ACA premium tax credit + tax on "
    "pre-tax money left at the terminal rate + local net cost) - w x value, value = the "
    "after-tax ending balance or net to heirs after all tax (the value measure), w = the "
    "ending-value weight; lower is better"
)
ALGORITHM = (
    "Coordinate search over per-year conversion actions, each candidate run through the full "
    "projection: seeds (each fill level in every year, no conversions, the 9a conversion "
    "policies under the same limits), then passes over the years trying no conversion, each "
    "fill level and half the current amount, keeping the best feasible improvement; the "
    "chosen schedule is re-run and checked year by year."
)

Action = FillLevel | Decimal | None  # a fill level, a fixed nominal amount, or no conversion
Progress = Callable[[int, int, Decimal | None], None]
MAX_CANDIDATES = 25


class Outer(Frozen):
    """The settings the conversion schedule is searched under."""

    claim_ages: dict[str, int] | None = None  # None: as in the plan
    withdrawal: WithdrawalStrategy

    @property
    def label(self) -> str:
        parts: list[str] = []
        if self.claim_ages:
            parts.append("SS " + ", ".join(f"{o} {a}" for o, a in self.claim_ages.items()))
        parts.append(self.withdrawal.kind.replace("_", " "))
        if self.withdrawal.kind == "bracket_fill":
            parts[-1] += f" {self.withdrawal.ceiling}" + (
                " past need" if self.withdrawal.fill_beyond_need else ""
            )
        return "; ".join(parts)


class _Eval:
    def __init__(
        self,
        label: str,
        source: Literal["plan", "no_conversions", "uniform", "lever", "search"],
        outer: Outer,
        actions: dict[int, Action],
        result: ProjectionResult,
        objective: Decimal,
        found: list[Breach],
        feasible: bool,
        why: str | None,
    ) -> None:
        self.label = label
        self.source = source
        self.outer = outer
        self.actions = actions
        self.result = result
        self.objective = objective
        self.breaches = found
        self.feasible = feasible
        self.why = why

    @property
    def realized(self) -> dict[int, Decimal]:
        return {r.year: r.conversions for r in self.result.rows if r.conversions > 0}

    def candidate(self) -> Candidate:
        s = self.result.summary
        return Candidate(
            label=self.label,
            source=self.source,
            objective=self.objective,
            score=s.score,
            lifetime_federal_tax=s.lifetime_federal_tax,
            lifetime_cliff_costs=s.lifetime_cliff_costs,
            lifetime_conversions=s.lifetime_conversions,
            after_tax_ending_balance=s.after_tax_ending_balance,
            shortfall_years=len(s.shortfall_years),
            feasible=self.feasible,
            net_to_heirs=s.net_to_heirs,
            infeasible_reason=self.why,
            claim_ages=self.outer.claim_ages,
            withdrawal=self.outer.withdrawal,
        )


class _Budget(Exception):
    pass


def default_years(scenario: Scenario, verified_rules: Sequence[TaxRules]) -> tuple[int, int]:
    """Scenario start to the year before the later owner's first RMD year (within the horizon)."""
    book = RuleBook(verified_rules, scenario.assumptions.inflation)
    rmd = first_rmd_years(scenario, book.for_year(scenario.start_year))
    end = min(max(rmd.values()) - 1, scenario.horizon_end)
    return scenario.start_year, max(end, scenario.start_year)


def _schedule_plan(actions: dict[int, Action], req: OptimizerRequest) -> RothConversionPlan:
    fixed = {y: a for y, a in actions.items() if isinstance(a, Decimal) and a > 0}
    fill: dict[int, FillLevel] = {
        y: a for y, a in actions.items() if a is not None and not isinstance(a, Decimal)
    }
    if not fixed and not fill:
        return RothConversionPlan(limits=req.limits)
    return RothConversionPlan(kind="schedule", schedule=fixed, fill=fill, limits=req.limits)


def _action_label(a: Action) -> str:
    if a is None:
        return "none"
    if isinstance(a, Decimal):
        return "fixed"
    return a


LEVER_CEILINGS: tuple[BracketCeiling, ...] = ("bracket_12", "bracket_22", "bracket_24")


def lever_plans(
    req: OptimizerRequest, start: int, end: int
) -> list[tuple[str, RothConversionPlan]]:
    """The step 9a conversion levers, over the searched years and under the request's limits."""
    base = RothConversionPlan(start_year=start, end_year=end, limits=req.limits)
    plans: list[tuple[str, RothConversionPlan]] = [
        (
            f"9a: ${amount:,}/yr (today's $)",
            base.model_copy(update={"kind": "fixed", "amount": Decimal(amount)}),
        )
        for amount in (25000, 50000)
    ]
    for c in LEVER_CEILINGS:
        plans.append(
            (
                f"9a: to the {CEILING_LABELS[c]}",
                base.model_copy(update={"kind": "fill_to_bracket", "ceiling": c}),
            )
        )
    plans.append(
        (
            "9a: to the last dollar under IRMAA tier 1",
            base.model_copy(update={"kind": "fill_to_threshold", "threshold": "irmaa_tier_1"}),
        )
    )
    return plans


def optimize_roth(
    scenario: Scenario,
    verified_rules: Sequence[TaxRules],
    request: OptimizerRequest | None = None,
    *,
    should_stop: Callable[[], bool] | None = None,
    progress: Progress | None = None,
) -> OptimizerResult:
    """Search a Roth conversion schedule for `scenario`. Pure and deterministic for the same
    inputs (unless `should_stop` cuts the search short, which sets `truncated`)."""
    req = request or OptimizerRequest()
    data, digest = snapshot(scenario)
    base = resolved(scenario, verified_rules)  # a tax-minimizing order becomes its fixed pick
    book = RuleBook(verified_rules, scenario.assumptions.inflation)
    d_start, d_end = default_years(base, verified_rules)
    start = req.start_year if req.start_year is not None else d_start
    end = req.end_year if req.end_year is not None else d_end
    start, end = max(start, base.start_year), min(end, base.horizon_end)
    years = tuple(range(start, end + 1)) if end >= start else ()
    has_pretax = any(isinstance(p.account, (TraditionalIra, EmployerPlan)) for p in base.accounts)
    weight = req.ending_value_weight
    evaluations = 0
    truncated_reason: str | None = None
    cache: dict[str, _Eval] = {}
    log: list[_Eval] = []

    def value(r: ProjectionResult) -> Decimal:
        s = r.summary
        if req.value_measure == "net_to_heirs" and s.net_to_heirs is not None:
            return s.net_to_heirs
        return s.after_tax_ending_balance

    def objective(r: ProjectionResult) -> Decimal:
        return cents((1 - weight) * r.summary.score - weight * value(r))

    def scenario_for(outer: Outer, plan: RothConversionPlan) -> Scenario:
        strategy = base.strategy.model_copy(
            update={"withdrawal": outer.withdrawal, "roth_conversion": plan}
        )
        update: dict[str, Any] = {"strategy": strategy}
        ages = outer.claim_ages or {}
        for owner, p in base.people.items():
            age = ages.get(owner)
            if age is None:
                continue
            assert p.social_security is not None
            ss = p.social_security.model_copy(
                update={"claim_age_years": age, "claim_age_months": 0}
            )
            update[owner] = p.model_copy(update={"social_security": ss})
        return base.model_copy(update=update)

    def run_plain(s: Scenario) -> ProjectionResult:
        nonlocal evaluations
        evaluations += 1
        return project_fixed(s, verified_rules)

    # 1. reference runs (not counted against the budget's cut-off: they are always needed)
    own = Outer(withdrawal=base.strategy.withdrawal)
    before = run_plain(base)
    reference = run_plain(scenario_for(own, RothConversionPlan()))
    ref_breaches = breaches(base, reference, req.limits, verified_rules, book=book)
    ref_shortfall = len(reference.summary.shortfall_years)

    def judge(s: Scenario, r: ProjectionResult) -> tuple[list[Breach], bool, str | None]:
        found = mark_unavoidable(
            breaches(s, r, req.limits, verified_rules, book=book), ref_breaches
        )
        new = [b for b in found if not b.unavoidable]
        if new:
            b = new[0]
            return found, False, f"{b.year}: {b.label} ({b.value:,.0f} > {b.limit:,.0f})"
        if len(r.summary.shortfall_years) > ref_shortfall:
            return found, False, "more shortfall years than the plan without conversions"
        return found, True, None

    def make_eval(
        label: str,
        source: Literal["plan", "no_conversions", "uniform", "lever", "search"],
        outer: Outer,
        actions: dict[int, Action],
        s: Scenario,
        r: ProjectionResult,
    ) -> _Eval:
        found, ok, why = judge(s, r)
        e = _Eval(label, source, outer, actions, r, objective(r), found, ok, why)
        log.append(e)
        return e

    def stop_now() -> bool:
        nonlocal truncated_reason
        if truncated_reason is not None:
            return True
        if evaluations >= req.max_evaluations:
            truncated_reason = f"evaluation budget reached ({req.max_evaluations} engine runs)"
        elif should_stop is not None and should_stop():
            truncated_reason = "runtime cap reached"
        return truncated_reason is not None

    best_obj: Decimal | None = None

    def evaluate(
        label: str,
        source: Literal["uniform", "lever", "search"],
        outer: Outer,
        actions: dict[int, Action],
        plan: RothConversionPlan | None = None,
    ) -> _Eval:
        nonlocal best_obj
        plan = plan if plan is not None else _schedule_plan(actions, req)
        key = outer.model_dump_json() + plan.model_dump_json()
        if key in cache:
            return cache[key]
        if stop_now():
            raise _Budget
        s = scenario_for(outer, plan)
        e = make_eval(label, source, outer, actions, s, run_plain(s))
        cache[key] = e
        if e.feasible and (best_obj is None or e.objective < best_obj):
            best_obj = e.objective
        if progress is not None:
            progress(evaluations, req.max_evaluations, best_obj)
        return e

    no_conv = make_eval("No conversions", "no_conversions", own, {}, base, reference)
    cache[own.model_dump_json() + RothConversionPlan(limits=req.limits).model_dump_json()] = no_conv
    plan_eval = make_eval("Plan as entered", "plan", own, {}, base, before)
    best: _Eval = no_conv
    lever_evals: list[_Eval] = []

    def better(e: _Eval, than: _Eval) -> bool:
        return e.feasible and (not than.feasible or e.objective < than.objective - 1)

    def seeds(outer: Outer) -> _Eval:
        top = (
            no_conv
            if outer == own
            else evaluate(f"{outer.label}; no conversions", "uniform", outer, {})
        )
        for level in req.levels:
            e = evaluate(
                f"{outer.label}; every year {level}", "uniform", outer, dict.fromkeys(years, level)
            )
            if better(e, top) or (not top.feasible and e.feasible):
                top = e
        return top

    def fixed_actions(e: _Eval) -> dict[int, Action]:
        return {y: a for y, a in e.realized.items() if y in years}

    def search(outer: Outer, start_from: _Eval) -> _Eval:
        current = start_from
        actions: dict[int, Action] = dict(current.actions) or fixed_actions(current)
        for n in range(1, req.max_passes + 1):
            changed = False
            for y in years:
                now = actions.get(y)
                realized = current.realized.get(y, ZERO)
                options: list[Action] = [None, *req.levels]
                if realized > 1:
                    options.append(cents(realized / 2))
                year_best = current
                year_action = now
                for a in options:
                    if a == now:
                        continue
                    trial = {**actions, y: a}
                    if a is None:
                        trial.pop(y)
                    e = evaluate(
                        f"{outer.label}; pass {n}: {y} -> {_action_label(a)}"
                        + (f" {a:,.0f}" if isinstance(a, Decimal) else ""),
                        "search",
                        outer,
                        trial,
                    )
                    if better(e, year_best):
                        year_best, year_action = e, a
                if year_best is not current:
                    current = year_best
                    if year_action is None:
                        actions.pop(y, None)
                    else:
                        actions[y] = year_action
                    changed = True
            if not changed:
                break
        return current

    try:
        if years and has_pretax:
            # 2. seeds under the plan's own settings, then the 9a conversion policies
            best = seeds(own)
            if better(plan_eval, best) and base.strategy.roth_conversion.kind != "none":
                best = plan_eval
            for label, plan in lever_plans(req, start, end):
                e = evaluate(label, "lever", own, {}, plan)
                lever_evals.append(e)
                if better(e, best):
                    best = e
            if base.strategy.roth_conversion.kind != "none":
                own_plan = base.strategy.roth_conversion.model_copy(update={"limits": req.limits})
                e = evaluate("Plan's own conversions under the limits", "lever", own, {}, own_plan)
                lever_evals.append(e)
                if better(e, best):
                    best = e
            # 4. joint search: other claiming ages / withdrawal orders, uniform seeds only
            outers = _outers(base, req)
            ranked: list[_Eval] = []
            for outer in outers:
                if outer == own:
                    continue
                ranked.append(seeds(outer))
            ranked.sort(key=lambda e: (not e.feasible, e.objective, e.label))
            # 3. coordinate passes from the best start under the plan's settings ...
            best = search(own, best)
            # ... and under the best other setting, when it starts out ahead
            if ranked and ranked[0].feasible and ranked[0].objective < best.objective:
                other = search(ranked[0].outer, ranked[0])
                if better(other, best):
                    best = other
    except _Budget:
        feasible = [e for e in log if e.feasible]
        if feasible:
            best = min(feasible, key=lambda e: (e.objective, e.label))

    # 5. the chosen schedule as fixed amounts (limits kept), re-run and checked
    chosen_amounts = {y: a for y, a in best.realized.items()}
    plan = (
        RothConversionPlan(kind="schedule", schedule=chosen_amounts, limits=req.limits)
        if chosen_amounts
        else RothConversionPlan(limits=req.limits)
    )
    final_s = scenario_for(best.outer, plan)
    final = project_fixed(final_s, verified_rules)
    evaluations += 1
    found, ok, _ = judge(final_s, final)
    strategy = final_s.strategy

    feasible_sorted = sorted((e for e in log if e.feasible), key=lambda e: (e.objective, e.label))
    seen: set[str] = set()
    distinct: list[_Eval] = []
    for e in feasible_sorted:
        k = e.outer.model_dump_json() + repr(sorted(e.realized.items()))
        if k not in seen:
            seen.add(k)
            distinct.append(e)
    runner = next(
        (e for e in distinct if e.realized != best.realized or e.outer != best.outer), None
    )
    gap = runner.objective - objective(final) if runner is not None else None
    lever_ok = [e for e in lever_evals if e.feasible]
    best_lever = min(lever_ok, key=lambda e: (e.objective, e.label)) if lever_ok else None

    after_obj = objective(final)
    before_obj = objective(before)
    reason = (
        f"Lowest objective of {len(log)} plans run: {best.label} "
        f"({after_obj:,.0f} vs {before_obj:,.0f} for the plan as entered"
        + (f", {best_lever.objective:,.0f} for the best 9a policy" if best_lever else "")
        + ")"
    )
    saved = before.summary.score - final.summary.score
    lost = value(before) - value(final)
    measure = (
        "net to heirs"
        if req.value_measure == "net_to_heirs" and final.summary.net_to_heirs is not None
        else "after-tax ending balance"
    )
    trade_off = lost > max(saved, ZERO) and lost > 0
    if trade_off:
        reason += (
            f"; trade-off: the {measure} falls {lost:,.0f}, more than the "
            f"{saved:,.0f} of tax and income-cliff effect saved (raise the ending-value weight)"
        )
    b_heirs, f_heirs = before.summary.net_to_heirs, final.summary.net_to_heirs
    if b_heirs is not None and f_heirs is not None:
        reason += f"; net to heirs {f_heirs - b_heirs:+,.0f} against the plan as entered"
    if not years:
        reason = "No conversion years in range: nothing to search."
    elif not has_pretax:
        reason = "No pre-tax accounts to convert: nothing to search."
    if runner is not None and gap is not None:
        reason += f"; runner-up {runner.label} is {gap:,.0f} higher"
    if truncated_reason:
        reason += f"; search truncated ({truncated_reason})"
    if req.optimize_claiming and _claim_lock(base):
        reason += f"; claiming ages not searched ({_claim_lock(base)})"
    if not ok:
        reason += "; WARNING: the re-verified run breaks a limit (see breaches)"

    schedule = _schedule_rows(base, final, before, best, req, book)
    return OptimizerResult(
        objective=OBJECTIVE,
        algorithm=ALGORITHM,
        search_space=(
            f"years {start}-{end}; actions per year: none, "
            + ", ".join(req.levels)
            + ", half the current amount; seeds: uniform levels, no conversions, 9a policies"
            + (
                "; Social Security claim ages " + "/".join(map(str, req.claim_ages))
                if req.optimize_claiming and not _claim_lock(base)
                else ""
            )
            + ("; withdrawal orders from 9a" if req.optimize_withdrawal else "")
            + f"; budget {req.max_evaluations} runs, {req.max_passes} passes"
        ),
        limits_text=describe_limits(req.limits) or "no limits",
        request=req,
        years=years,
        schedule=schedule,
        strategy=strategy,
        claim_ages=best.outer.claim_ages,
        before=before.summary,
        after=final.summary,
        before_objective=before_obj,
        after_objective=after_obj,
        no_conversions=no_conv.candidate(),
        best_lever=best_lever.candidate() if best_lever else None,
        candidates=tuple(e.candidate() for e in distinct[:MAX_CANDIDATES]),
        evaluations=evaluations,
        truncated=truncated_reason is not None,
        truncated_reason=truncated_reason,
        breaches=tuple(found),
        verified=ok,
        trade_off=trade_off,
        reason=reason,
        runner_up=runner.label if runner is not None else None,
        score_gap=gap,
        input_snapshot={"scenario": data, "request": req.model_dump(mode="json")},
        input_hash=digest,
    )


def _claim_lock(base: Scenario) -> str | None:
    """Why claim ages cannot be varied (the projection ignores the saved ones), if they cannot."""
    if base.never_claim_social_security:
        return SS_OFF
    return SS_EARLY_LOCKED if base.ss_claim_early_reinvest else None


def _outers(base: Scenario, req: OptimizerRequest) -> list[Outer]:
    people = [
        o
        for o, p in base.people.items()
        if p.social_security is not None and p.social_security.pia_monthly is not None
    ]
    claims: list[dict[str, int] | None] = [None]
    if req.optimize_claiming and people and not _claim_lock(base):
        claims = [
            dict(zip(people, combo, strict=True))
            for combo in product(sorted(set(req.claim_ages)), repeat=len(people))
        ]
    withdrawals = [base.strategy.withdrawal]
    if req.optimize_withdrawal:
        for w in candidate_withdrawals():
            if w not in withdrawals:
                withdrawals.append(w)
    return [Outer(claim_ages=c, withdrawal=w) for c, w in product(claims, withdrawals)]


def _schedule_rows(
    scenario: Scenario,
    final: ProjectionResult,
    before: ProjectionResult,
    best: _Eval,
    req: OptimizerRequest,
    book: RuleBook,
) -> tuple[ScheduleYear, ...]:
    before_conv = {r.year: r.conversions for r in before.rows}
    out: list[ScheduleYear] = []
    for r in final.rows:
        lim = year_limits(scenario, req.limits, book, r.year)
        out.append(
            ScheduleYear(
                year=r.year,
                action=_action_label(best.actions.get(r.year))
                if best.actions
                else ("fixed" if r.conversions else "none"),
                conversion=r.conversions,
                conversion_real=cents(r.conversions / r.deflator),
                deflator=r.deflator,
                before=before_conv.get(r.year, ZERO),
                ordinary_taxable_income=ordinary_taxable_income(r),
                taxable_income=r.taxable_income,
                irmaa_magi=r.cliffs.magi["irmaa"],
                aca_magi=r.cliffs.magi["aca"],
                federal_tax=r.federal_tax,
                marginal_rate=r.marginal_rate,
                limits={label: limit for label, limit in lim.values()},
                trace=[t for t in r.trace if t.step == "roth_conversion"],
            )
        )
    return tuple(out)


__all__ = ["ALGORITHM", "OBJECTIVE", "default_years", "lever_plans", "optimize_roth"]
