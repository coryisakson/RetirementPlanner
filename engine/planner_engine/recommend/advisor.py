"""The recommendation engine (step 12b): a working-years recommendation and a retirement
recommendation for each location in the timeline, ranked from candidates the engine ran on one
shared set of return paths. Pure and deterministic for a given seed (unless the time bound
stops the search, which the result flags).

Algorithm (coordinate search, not a full cross product):
1. Resolve a tax-minimizing withdrawal policy once (fixed returns), as the Monte Carlo does.
2. Build the path set once from the market model (a "fixed" model runs the lognormal Monte
   Carlo with the plan's seed), at most `paths` paths; hash it. Every candidate runs on this
   list, so candidates are compared path by path (paired).
3. Run the plan as entered; its lifetime spending sets the score scale (`score.py`).
4. For each decision in `candidates.decision_specs` order: run every candidate of the grid
   (the current setting first) with all other decisions at their current best, rank, and keep
   the winner as the new current plan. Candidates already run (same scenario hash) are reused.
   `passes` sweeps repeat this over all decisions.
5. Stop early (`truncated`) when `should_stop` turns true or `max_candidates` candidate runs
   are used; decisions not reached keep their current setting and say "not searched".
6. Derived figures (bridge balance, cliff targets, local-currency settings) come from the
   deterministic (fixed-return) projection of the final plan.
Only candidates the engine ran can be chosen: the code asserts every chosen key is in the
evaluated list and the final plan's hash was run.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from planner_engine.accounts.ages import date_reaching
from planner_engine.accounts.money import ZERO, cents
from planner_engine.markets.history import HistoricalSeries
from planner_engine.markets.returns import YearlyPath
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import ProjectionResult, YearRow
from planner_engine.recommend.candidates import (
    DecisionSpec,
    Option,
    decision_specs,
    first_retired_year,
    location_key,
    location_name,
    retirement_locations,
)
from planner_engine.recommend.levers import snapshot
from planner_engine.recommend.models import (
    BridgeTarget,
    Candidate,
    CliffTarget,
    Decision,
    DecisionChange,
    InputSnapshot,
    LocationRecommendation,
    RecommendationDiff,
    RecommendationResult,
    RecommendRequest,
    TargetLine,
    WorkingRecommendation,
)
from planner_engine.recommend.score import (
    CLOSE_CALL,
    METHOD,
    METRIC_LABELS,
    Metrics,
    describe_change,
    drivers,
    feasible,
    metrics,
    rank_key,
    scale_of,
    score,
)
from planner_engine.recommend.store import CandidateStore, NoStore
from planner_engine.rules.models import TaxRules
from planner_engine.simulate.models import PathOutcome
from planner_engine.simulate.run import build_paths, evaluate_serial, fixed_search
from planner_engine.tax.common import TraceEntry

Evaluate = Callable[[Scenario, Sequence[YearlyPath]], list[PathOutcome]]
ShouldStop = Callable[[], bool]
Progress = Callable[[int, int], None]  # (candidate runs done, upper bound)

ALGORITHM = (
    "Coordinate search: decisions in a fixed order (allocation, asset location, 401(k) Roth "
    "split, after-tax contributions, savings, mortgage, spending strategy, Social Security, then "
    "per location the withdrawal order and Roth conversions, then QCDs). Each decision runs its "
    "bounded grid with every other decision at its current best and keeps the winner. Not a full "
    "cross product: interactions are caught only as far as the order and extra passes allow."
)


def paths_hash(paths: Sequence[YearlyPath]) -> str:
    h = hashlib.sha256()
    for p in paths:
        h.update(
            json.dumps(
                [p.label, p.start_year, p.rates, p.inflation, p.fx_change],
                default=str,
                separators=(",", ":"),
            ).encode()
        )
    return h.hexdigest()


def serial_evaluator(rules: Sequence[TaxRules]) -> Evaluate:
    def run(scenario: Scenario, paths: Sequence[YearlyPath]) -> list[PathOutcome]:
        return evaluate_serial(scenario, rules, paths, lambda: False, lambda d, t: None)

    return run


def _start_portfolio(s: Scenario) -> Decimal:
    return sum((p.account.total for p in s.accounts), ZERO)


def _rules_years(rules: Sequence[TaxRules]) -> tuple[str, ...]:
    return tuple(f"{r.tax_year} {r.status}" for r in sorted(rules, key=lambda r: r.tax_year))


def _gap(a: Decimal, b: Decimal) -> tuple[Decimal, Decimal | None]:
    gap = (a - b).quantize(Decimal("0.000001"))
    rel = (gap / abs(b)).quantize(Decimal("0.0001")) if b else None
    return gap, rel


def _reason(
    ranked: list[Candidate], min_success: Decimal | None, by_key: dict[str, Metrics]
) -> str:
    best = ranked[0]
    if len(ranked) == 1:
        return f"Only one candidate ran: {best.label}."
    runner = ranked[1]
    gap, rel = _gap(best.score, runner.score)
    head = (
        f"Keep {best.label}" if best.order == 0 else f"Change to {best.label}"
    ) + f": best of {len(ranked)} candidates (score {best.score})"
    if not best.feasible:
        head += (
            f"; no candidate reaches the {min_success:.0%} success floor, so the best score is "
            "shown"
        )
    why = drivers(best.contributions, runner.contributions)
    parts = [describe_change(k, by_key[best.key], by_key[runner.key]) for k, _ in why]
    out = f"{head}. Runner-up {runner.label} scores {gap} lower"
    if rel is not None:
        out += f" ({rel:.2%})"
    if parts:
        out += "; driven by " + ", ".join(parts)
    if gap < CLOSE_CALL:
        out += ". Close call: the two are within the noise of the path set"
    return out + "."


@dataclass
class SearchStats:
    """Filled by `recommend` when the caller passes one: how often a candidate was answered from
    this run's memo (same scenario hash, no evaluation) and how often it was evaluated. Not part
    of the result, so the stored JSON is unchanged."""

    memo_hits: int = 0
    evaluated: int = 0
    store_hits: int = 0  # answered from the candidate store: a logical run, not a physical one


class _Search:
    def __init__(
        self,
        paths: list[YearlyPath],
        phash: str,
        evaluate: Evaluate,
        request: RecommendRequest,
        min_success: Decimal | None,
        should_stop: ShouldStop,
        progress: Progress,
        upper: int,
        store: CandidateStore,
    ) -> None:
        self.store = store
        self.paths = paths
        self.phash = phash
        self.evaluate = evaluate
        self.request = request
        self.min_success = min_success
        self.should_stop = should_stop
        self.progress = progress
        self.upper = upper
        self.evaluated: dict[str, Metrics] = {}
        self.runs = 0
        self.stopped: str | None = None
        self.stats = SearchStats()

    def run(self, scenario: Scenario) -> tuple[str, Metrics | None]:
        h = snapshot(scenario)[1]
        if h in self.evaluated:
            self.stats.memo_hits += 1
            return h, self.evaluated[h]
        m = self.store.get(h, self.phash)
        # A stored candidate costs no evaluation, so the clock does not stop it; it still counts
        # as a run, so a resumed search walks the same path and ends where a cold one would.
        if m is None and self.runs and self.should_stop():
            self.stopped = "the time limit was reached"
            return h, None
        if self.runs >= self.request.max_candidates:
            self.stopped = f"the limit of {self.request.max_candidates} candidate runs was reached"
            return h, None
        if m is None:
            outs = self.evaluate(scenario, self.paths)
            if len(outs) != len(self.paths):
                raise RuntimeError("a candidate did not run on every path of the shared set")
            m = metrics(outs)
            self.store.put(h, self.phash, m)
            self.stats.evaluated += 1
        else:
            self.stats.store_hits += 1
        self.evaluated[h] = m
        self.runs += 1
        self.progress(self.runs, self.upper)
        return h, m


def recommend(
    scenario: Scenario,
    rules: Sequence[TaxRules],
    history: HistoricalSeries,
    request: RecommendRequest | None = None,
    *,
    evaluate: Evaluate | None = None,
    should_stop: ShouldStop = lambda: False,
    progress: Progress = lambda done, total: None,
    stats: SearchStats | None = None,
    store: CandidateStore | None = None,
) -> RecommendationResult:
    request = request or RecommendRequest()
    settings = scenario.recommendation
    weights = request.weights or settings.weights
    min_success = (
        request.min_success_rate
        if request.min_success_rate is not None
        else settings.min_success_rate
    )
    market = request.market or scenario.market
    if market.model == "fixed":
        market = market.model_copy(update={"model": "lognormal"})
    n_paths = request.paths or settings.paths
    seed = request.seed if request.seed is not None else market.seed
    market = market.model_copy(update={"paths": n_paths, "seed": seed})
    original = scenario
    base = fixed_search(scenario.model_copy(update={"market": market}), rules)
    paths = build_paths(base, market, history)[:n_paths]
    phash = paths_hash(paths)
    evaluate = evaluate or serial_evaluator(rules)
    specs = decision_specs(base, _start_rules(base, rules))
    upper = min(
        request.max_candidates,
        1 + request.passes * sum(1 + len(s.options(base)) for s in specs if not s.not_applicable),
    )
    search = _Search(
        paths,
        phash,
        evaluate,
        request,
        min_success,
        should_stop,
        progress,
        upper,
        store or NoStore(),
    )
    base_hash, ref = search.run(base)
    assert ref is not None
    scale = scale_of(ref, _start_portfolio(base))
    ref_score = score(ref, scale, weights).score

    records: dict[str, Decision] = {}
    scenarios_by_hash: dict[str, Scenario] = {base_hash: base}
    incumbent = base
    for _ in range(request.passes):
        for spec in specs:
            if spec.not_applicable:
                _, label, _ = spec.current(base)
                records[spec.key] = Decision(
                    key=spec.key,
                    section=spec.section,  # type: ignore[arg-type]
                    location_id=spec.location_id,
                    title=spec.title,
                    status="not_applicable",
                    not_applicable=spec.not_applicable,
                    as_entered=label,
                    reason=f"Not applicable: {spec.not_applicable}.",
                    grid=spec.grid,
                )
                continue
            incumbent = _decide(
                spec, incumbent, base, search, scale, weights, records, scenarios_by_hash
            )
    if stats is not None:
        stats.memo_hits, stats.evaluated = search.stats.memo_hits, search.stats.evaluated
        stats.store_hits = search.stats.store_hits
    final_hash = snapshot(incumbent)[1]
    assert final_hash in search.evaluated, "the recommended plan was not run"
    for d in records.values():
        if d.chosen is not None:
            assert d.chosen in {c.key for c in d.candidates}
            chosen = next(c for c in d.candidates if c.key == d.chosen)
            assert chosen.scenario_hash in search.evaluated
            assert chosen.paths_hash == phash
    final_metrics = search.evaluated[final_hash]
    final_score = score(final_metrics, scale, weights).score

    fixed = project(incumbent, rules)
    ordered = [records[s.key] for s in specs if s.key in records]
    working = WorkingRecommendation(
        decisions=tuple(d for d in ordered if d.section == "working"),
        bridge=bridge_target(incumbent, fixed),
        notes=_working_notes(incumbent),
    )
    retirement = _locations(incumbent, fixed, [d for d in ordered if d.section == "retirement"])
    changes = tuple(f"{d.title}: {d.as_entered} -> {d.chosen_label}" for d in ordered if d.changed)
    data, _ = snapshot(original)
    snap = InputSnapshot(
        scenario_hash=snapshot(original)[1],
        scenario=data,
        rules_years=_rules_years(rules),
        seed=seed,
        market_model=market.model,
        paths=len(paths),
        paths_hash=phash,
        weights=weights,
        min_success_rate=min_success,
        passes=request.passes,
    )
    trace = (
        TraceEntry(
            step="recommend_scale",
            description="Dollar metrics are divided by the lifetime real spending of the plan as "
            "entered (score scale S); score = sum(weight x scaled metric) / sum(weights)",
            lines={
                "scale": scale,
                "reference_score": ref_score,
                "recommended_score": final_score,
                **{f"weight_{k}": getattr(weights, k) for k in METRIC_LABELS},
            },
        ),
    )
    recommended = incumbent.model_copy(update={"market": original.market})
    return RecommendationResult(
        method=METHOD,
        algorithm=ALGORITHM,
        snapshot=snap,
        scale=scale.quantize(Decimal("0.01")),
        reference=ref,
        recommended=final_metrics,
        reference_score=ref_score,
        recommended_score=final_score,
        working=working,
        retirement=retirement,
        recommended_scenario=recommended.model_dump(mode="json"),
        recommended_hash=snapshot(recommended)[1],
        changes=changes,
        evaluations=search.runs,
        projections=search.runs * len(paths),
        truncated=search.stopped is not None,
        truncated_reason=(
            f"Search stopped: {search.stopped}; decisions not reached keep their current setting"
            if search.stopped
            else None
        ),
        trace=trace,
    )


def _start_rules(s: Scenario, rules: Sequence[TaxRules]) -> TaxRules:
    """The verified rules of the start year, else the latest verified year before it."""
    usable = [r for r in rules if r.tax_year <= s.start_year] or list(rules)
    return max(usable, key=lambda r: r.tax_year)


def _decide(
    spec: DecisionSpec,
    incumbent: Scenario,
    original: Scenario,
    search: _Search,
    scale: Decimal,
    weights: Any,
    records: dict[str, Decision],
    scenarios: dict[str, Scenario],
) -> Scenario:
    cur_vid, cur_label, cur_value = spec.current(incumbent)
    orig_vid, orig_label, _ = spec.current(original)
    options: list[Option] = [Option(cur_vid, cur_label, cur_value, lambda s: s)]
    options += [o for o in spec.options(incumbent) if o.vid != cur_vid]
    cands: list[Candidate] = []
    by_key: dict[str, Metrics] = {}
    seen: set[str] = set()
    skipped = 0
    for order, o in enumerate(options):
        sc = (
            Scenario.model_validate(o.apply(incumbent).model_dump(mode="json"))
            if order
            else incumbent
        )
        h, m = search.run(sc)
        if h in seen:
            continue
        if m is None:
            skipped += 1
            continue
        seen.add(h)
        scenarios[h] = sc
        sc_ = score(m, scale, weights)
        key = f"{spec.key}={o.vid}"
        by_key[key] = m
        cands.append(
            Candidate(
                key=key,
                decision=spec.key,
                label=o.label,
                value=o.value,
                order=order,
                as_entered=o.vid == orig_vid,
                scenario_hash=h,
                paths_hash=search.phash,
                metrics=m,
                normalised=sc_.normalised,
                contributions=sc_.contributions,
                score=sc_.score,
                feasible=feasible(m, search.min_success),
            )
        )
    ranked = sorted(cands, key=lambda c: rank_key(c.score, c.feasible, c.order))
    ranked = [c.model_copy(update={"rank": i + 1}) for i, c in enumerate(ranked)]
    best = ranked[0]
    runner = ranked[1] if len(ranked) > 1 else None
    gap, rel = _gap(best.score, runner.score) if runner is not None else (None, None)
    reason = _reason(ranked, search.min_success, by_key)
    status = "searched"
    if skipped:
        reason += f" Search stopped after {len(ranked)} of {len(options)} candidates."
        if len(ranked) == 1:
            status = "not_searched"
    records[spec.key] = Decision(
        key=spec.key,
        section=spec.section,  # type: ignore[arg-type]
        location_id=spec.location_id,
        title=spec.title,
        status=status,  # type: ignore[arg-type]
        as_entered=orig_label,
        chosen=best.key,
        chosen_label=best.label,
        chosen_value=best.value,
        changed=best.key.split("=", 1)[1] != orig_vid,
        runner_up=runner.key if runner else None,
        runner_up_label=runner.label if runner else None,
        score_gap=gap,
        relative_gap=rel,
        close_call=gap is not None and gap < CLOSE_CALL,
        reason=reason,
        candidates=tuple(ranked),
        grid=spec.grid,
    )
    return scenarios[best.scenario_hash]


# --- derived figures ------------------------------------------------------------------------------


def _access_year(birth: date) -> int:
    """First year someone is 59½ on January 1 (penalty-free for the whole year)."""
    d = date_reaching(birth, Decimal("59.5"))
    return d.year if (d.month, d.day) == (1, 1) else d.year + 1


def bridge_target(s: Scenario, fixed: ProjectionResult) -> BridgeTarget:
    retirement_owners = {
        p.account.owner
        for p in s.accounts
        if p.account.kind in ("employer_plan", "traditional_ira", "roth_ira")
    }
    first = first_retired_year(s)
    access = min(
        (_access_year(s.people[o].birth_date) for o in retirement_owners if o in s.people),
        default=None,
    )
    rows = {r.year: r for r in fixed.rows}
    working_years = [y for y in rows if y < first]
    last_work = rows.get(max(working_years)) if working_years else None

    def liquid(r: YearRow, end: bool) -> Decimal:
        bal = r.end_balances if end else r.start_balances
        ids = {p.account.id for p in s.accounts if p.account.kind in ("taxable", "cash")}
        return sum((v for k, v in bal.items() if k in ids), ZERO)

    if last_work is not None:
        available = cents(liquid(last_work, True) / last_work.deflator)
    elif fixed.rows:
        available = cents(liquid(fixed.rows[0], False))
    else:
        available = ZERO
    if access is None or first > s.horizon_end or access <= first:
        why = (
            "nobody holds retirement accounts"
            if access is None
            else "someone still works to the end"
            if first > s.horizon_end
            else f"retirement money is penalty-free from {access}, by the first retired year "
            f"{first}"
        )
        return BridgeTarget(
            needed=False,
            first_retired_year=first if first <= s.horizon_end else None,
            access_year=access,
            years=(),
            need_real=ZERO,
            available_real=available,
            shortfall_real=ZERO,
            penalty_years=(),
            explanation=f"No bridge needed: {why}.",
        )
    years = tuple(y for y in range(first, access) if y in rows)
    lines: list[TargetLine] = []
    need = ZERO
    for y in years:
        r = rows[y]
        gap = (
            r.spending
            + r.federal_tax
            + r.local_tax
            - r.income.social_security
            - r.income.pension
            - r.income.wages
        )
        real = cents(max(gap, ZERO) / r.deflator)
        need += real
        lines.append(
            TargetLine(
                key=str(y),
                label=f"{y}: spending + federal and local tax - Social Security - pensions",
                value=real,
                note="start-year dollars",
            )
        )
    penalty = tuple(r.year for r in fixed.rows if r.penalties and r.year < access)
    short = max(need - available, ZERO)
    return BridgeTarget(
        needed=True,
        first_retired_year=first,
        access_year=access,
        years=years,
        need_real=need,
        available_real=available,
        shortfall_real=short,
        penalty_years=penalty,
        explanation=(
            f"Years {years[0]}-{years[-1]} come before anyone with retirement money is 59½ on "
            f"January 1 ({access}). They need ${need:,.0f} (today's $) from brokerage and cash; "
            f"the plan has ${available:,.0f} there at the retirement date"
            + (f", short by ${short:,.0f}" if short else ", enough")
            + ". Rule of 55, 72(t) and Roth IRA contribution basis can cover more; the year "
            "table shows any 10% additional tax as its own line."
        ),
        trace=tuple(lines),
    )


def _working_notes(s: Scenario) -> tuple[str, ...]:
    out = ["Asset-class level only, never named securities or funds."]
    if s.allocation is not None and s.allocation.retirement_stock_share is not None:
        out.append(
            "Glide path: the stock share moves in a straight line each year to the retirement "
            "date, then stays."
        )
    return tuple(out)


def _cliff_targets(rows: Sequence[YearRow]) -> list[CliffTarget]:
    by: dict[str, list[tuple[int, Decimal | None, str, Decimal | None]]] = {}
    for r in rows:
        for h in r.cliffs.headroom:
            room = -h.over_by if h.over_by else h.headroom
            by.setdefault(h.cliff, []).append((r.year, room, h.label, h.threshold))
    out: list[CliffTarget] = []
    names = {"aca": "ACA subsidy cliff", "medicaid": "Medicaid income line", "irmaa": "IRMAA"}
    for kind in ("aca", "medicaid", "irmaa"):
        items = by.get(kind)
        if not items:
            continue
        known = [x[1] for x in items if x[1] is not None]
        limits = [x[3] for x in items if x[3] is not None]
        note = (
            f"keep MAGI at or under the next threshold ({items[0][2]}); thresholds "
            f"${min(limits):,.0f}-${max(limits):,.0f} in these years"
            if limits
            else "no threshold above"
        )
        if kind == "irmaa":
            note += " (MAGI sets premiums two years later)"
        out.append(
            CliffTarget(
                key=kind,
                label=names[kind],
                years=tuple(x[0] for x in items),
                limit_note=note,
                min_headroom=min(known) if known else None,
                over_years=tuple(x[0] for x in items if x[1] is not None and x[1] < 0),
            )
        )
    health = sum((r.local_health_cost for r in rows), ZERO)
    if health:
        out.append(
            CliffTarget(
                key="health_contributions",
                label="Health insurance contributions abroad",
                years=tuple(r.year for r in rows if r.local_health_cost),
                limit_note="statutory or private health cost of the location profile; where it "
                "is a share of income, every extra dollar of income (conversions, withdrawals) "
                "raises it",
                min_headroom=None,
                over_years=(),
                amount=cents(health),
            )
        )
    return out


def _spending_lines(s: Scenario, rows: Sequence[YearRow]) -> list[TargetLine]:
    if not rows:
        return []
    r = rows[0]
    rate = r.usd_per_unit or Decimal(1)
    local = cents(r.base_spending / rate)
    cur = r.currency
    st = s.spending.strategy
    out = [
        TargetLine(
            key="first_year_spending",
            label=f"{r.year}: {st.describe()}",
            value=local,
            note=f"{cur} a year (USD {r.base_spending:,.0f} at {rate} USD per {cur})",
        )
    ]
    if st.kind == "buckets":
        out.append(
            TargetLine(
                key="cash_bucket",
                label=f"cash bucket: {st.cash_years} years of spending",
                value=cents(local * st.cash_years),
                note=cur,
            )
        )
        out.append(
            TargetLine(
                key="bond_bucket",
                label=f"bond bucket: {st.bond_years} years of spending",
                value=cents(local * st.bond_years),
                note=cur,
            )
        )
    if st.kind == "floor_ceiling" and st.floor is not None and st.ceiling is not None:
        idx = r.deflator
        out.append(
            TargetLine(
                key="floor",
                label="spending floor",
                value=cents(st.floor * idx / rate),
                note=f"{cur}, {r.year} prices",
            )
        )
        out.append(
            TargetLine(
                key="ceiling",
                label="spending ceiling",
                value=cents(st.ceiling * idx / rate),
                note=f"{cur}, {r.year} prices",
            )
        )
    return out


def _locations(
    s: Scenario, fixed: ProjectionResult, decisions: list[Decision]
) -> tuple[LocationRecommendation, ...]:
    out: list[LocationRecommendation] = []
    locs = retirement_locations(s)
    rows_by_year = {r.year: r for r in fixed.rows}
    first_loc = locs[0][0] if locs else None
    for loc, years in locs:
        rows = [rows_by_year[y] for y in years if y in rows_by_year]
        profile = next(
            (p for p in (*s.locations, s.location) if p is not None and p.id == loc), None
        )
        mine: list[Decision] = []
        for d in decisions:
            target = _display_location(s, d)
            if target == loc or (target is None and loc == first_loc and d.location_id is None):
                mine.append(d)
        notes: list[str] = []
        if any(d.key == "spending_strategy" for d in decisions) and not any(
            d.key == "spending_strategy" for d in mine
        ):
            notes.append(
                "The spending strategy is chosen once for the whole retirement; its settings in "
                "this location's currency are below."
            )
        out.append(
            LocationRecommendation(
                location_id=loc,
                name=location_name(s, loc),
                currency=profile.currency if profile is not None else "USD",
                first_year=years[0],
                last_year=years[-1],
                us_resident=profile.us_resident if profile is not None else True,
                decisions=tuple(mine),
                spending_settings=tuple(_spending_lines(s, rows)),
                cliff_targets=tuple(_cliff_targets(rows)),
                notes=tuple(notes),
            )
        )
    return tuple(out)


def _display_location(s: Scenario, d: Decision) -> str | None:
    """Where a whole-plan decision is shown: Social Security where the chosen claim year falls,
    else the decision's own location."""
    if d.key.startswith("social_security:") and isinstance(d.chosen_value, int):
        owner = d.key.split(":", 1)[1]
        p = s.people.get(owner)  # type: ignore[call-overload]
        if p is not None:
            y = min(max(p.birth_date.year + d.chosen_value, s.start_year), s.horizon_end)
            first = first_retired_year(s)
            return location_key(s, max(y, min(first, s.horizon_end)))
    return d.location_id


# --- history diff ---------------------------------------------------------------------------------


def diff_recommendations(
    older: RecommendationResult,
    newer: RecommendationResult,
    older_label: str = "older",
    newer_label: str = "newer",
) -> RecommendationDiff:
    """Decision by decision: the old and new recommended setting and the score change."""

    def all_decisions(r: RecommendationResult) -> dict[str, Decision]:
        out = {d.key: d for d in r.working.decisions}
        for loc in r.retirement:
            out.update({d.key: d for d in loc.decisions})
        return out

    a, b = all_decisions(older), all_decisions(newer)
    keys = list(a) + [k for k in b if k not in a]
    rows: list[DecisionChange] = []
    for k in keys:
        da, db = a.get(k), b.get(k)

        def score_of(d: Decision | None) -> Decimal | None:
            if d is None or d.chosen is None:
                return None
            return next(c.score for c in d.candidates if c.key == d.chosen)

        old = da.chosen_label if da is not None else None
        new = db.chosen_label if db is not None else None
        rows.append(
            DecisionChange(
                key=k,
                title=(db or da).title if (db or da) is not None else k,  # type: ignore[union-attr]
                old=old,
                new=new,
                old_score=score_of(da),
                new_score=score_of(db),
                changed=old != new,
            )
        )
    sa, sb = older.snapshot, newer.snapshot
    changed = [r for r in rows if r.changed]
    summary = (
        f"{len(changed)} of {len(rows)} decisions changed"
        + ("; inputs changed" if sa.scenario_hash != sb.scenario_hash else "")
        + ("; weights changed" if sa.weights != sb.weights else "")
        + ("; seed changed" if sa.seed != sb.seed else "")
    )
    return RecommendationDiff(
        older=older_label,
        newer=newer_label,
        inputs_changed=sa.scenario_hash != sb.scenario_hash,
        weights_changed=sa.weights != sb.weights,
        seed_changed=sa.seed != sb.seed,
        decisions=tuple(rows),
        score_change=newer.recommended_score - older.recommended_score,
        summary=summary,
    )


__all__ = [
    "ALGORITHM",
    "Evaluate",
    "SearchStats",
    "bridge_target",
    "diff_recommendations",
    "paths_hash",
    "recommend",
    "serial_evaluator",
]
