"""Engine benchmark on SYNTHETIC scenarios: wall time and projection-run counts per operation.

    .venv/bin/python scripts/bench_engine.py            # table + cProfile top 20
    .venv/bin/python scripts/bench_engine.py --no-profile

A "project call" is one full year-loop run (`project_fixed`, which `project` wraps), counted by
wrapping that name in every engine module that holds a reference to it. Never point this at real
plan data: the scenarios are built here from `planner_api.sample`.
"""

from __future__ import annotations

import argparse
import copy
import cProfile
import pstats
import sys
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
for sub in ("api", "engine"):
    if str(ROOT / sub) not in sys.path:
        sys.path.insert(0, str(ROOT / sub))

from planner_api.projection import verified_rules  # noqa: E402
from planner_api.sample import sample_scenario  # noqa: E402
from planner_api.simulation import history  # noqa: E402
from planner_engine.projection import Scenario, project  # noqa: E402
from planner_engine.recommend.advisor import recommend  # noqa: E402
from planner_engine.recommend.levers import analyze_levers, compare_claiming  # noqa: E402
from planner_engine.recommend.models import RecommendRequest  # noqa: E402
from planner_engine.rules import TaxRules  # noqa: E402

RULES_DIR = ROOT / "rules"
RECOMMEND_REQUEST = {"paths": 2, "seed": 4, "max_candidates": 12}


def _roth(owner: str, account_id: str, balance: str) -> dict[str, Any]:
    return {
        "account": {
            "kind": "roth_ira",
            "id": account_id,
            "name": account_id,
            "owner": owner,
            "contributions": balance,
            "earnings": "20000.00",
            "first_contribution_year": 2015,
        },
        "asset_mix": {"stocks": "0.70", "bonds": "0.30"},
    }


def sample_data() -> dict[str, Any]:
    return sample_scenario()


def bench_data() -> dict[str, Any]:
    """The sample plus extra accounts, two properties (one rented, one sold) and early-claim
    reinvest on, over a 40-year horizon."""
    d = sample_scenario()
    d["name"] = "Bench: large synthetic"
    d["end_year"] = 2065
    d["accounts"] += [
        _roth("taxpayer", "alex-roth", "90000.00"),
        {
            "account": {
                "kind": "traditional_ira",
                "id": "alex-ira",
                "name": "Alex IRA",
                "owner": "taxpayer",
                "balance": "210000.00",
            },
            "asset_mix": {"stocks": "0.55", "bonds": "0.45"},
        },
        {
            "account": {
                "kind": "traditional_ira",
                "id": "sam-ira",
                "name": "Sam IRA",
                "owner": "spouse",
                "balance": "150000.00",
            },
            "asset_mix": {"stocks": "0.50", "bonds": "0.50"},
        },
        {
            "account": {
                "kind": "hsa",
                "id": "hsa",
                "name": "HSA",
                "owner": "taxpayer",
                "balance": "35000.00",
            },
            "asset_mix": {"stocks": "0.60", "bonds": "0.40"},
        },
        {
            "account": {
                "kind": "taxable",
                "id": "sam-brokerage",
                "name": "Sam brokerage",
                "owner": "spouse",
                "balance": "120000.00",
                "cost_basis": "80000.00",
                "dividend_yield": "0.012",
            },
            "asset_mix": {"stocks": "0.75", "bonds": "0.25"},
        },
    ]
    d["properties"] = [
        {
            "id": "rental",
            "label": "Rental",
            "location_id": "us-id-mccall",
            "value": "350000.00",
            "rented": True,
            "monthly_rent": "2200.00",
            "rental_expenses_annual": "4000.00",
        },
        {
            "id": "lot",
            "label": "Lot to sell",
            "location_id": "us-id-mccall",
            "value": "260000.00",
            "purchase_basis": "150000.00",
            "sold_year": 2038,
            "sale_proceeds_to": "brokerage",
        },
    ]
    d["ss_claim_early_reinvest"] = True
    return d


def variants() -> dict[str, dict[str, Any]]:
    """Six synthetic scenarios: the sample, the bench scenario and four feature variants."""
    early = sample_scenario()
    early["ss_claim_early_reinvest"] = True

    props = sample_scenario()
    props["properties"] = copy.deepcopy(bench_data()["properties"])

    single = sample_scenario()
    single["name"] = "Single filer"
    single["filing_status"] = "single"
    single["spouse"] = None
    single["accounts"] = [a for a in single["accounts"] if a["account"].get("owner") != "spouse"]
    single["health"]["coverage"] = [
        c for c in single["health"]["coverage"] if c["person"] == "taxpayer"
    ]
    single["estate"]["heirs"] = single["estate"]["heirs"][:1]

    mortgage = sample_scenario()
    mortgage["home"] = {"value": "450000.00", "location_id": "us-id-mccall"}
    mortgage["mortgage"] = {
        "balance": "220000.00",
        "annual_rate": "0.045",
        "monthly_payment": "1800.00",
        "remaining_months": 240,
        "escrow_annual": "5200.00",
        "escrow_property_tax": "3200.00",
    }
    return {
        "sample": sample_scenario(),
        "bench": bench_data(),
        "early_claim_reinvest": early,
        "rented_and_sold_property": props,
        "single_filer": single,
        "mortgage": mortgage,
    }


def load_rules() -> Sequence[TaxRules]:
    return verified_rules(RULES_DIR)


@contextmanager
def count_project_calls() -> Iterator[list[int]]:
    """Count full projection runs: wrap `project_fixed` wherever an engine module imported it."""
    from planner_engine.projection import run as run_mod

    original = run_mod.project_fixed
    counter = [0]

    def counted(*args: Any, **kwargs: Any) -> Any:
        counter[0] += 1
        return original(*args, **kwargs)

    patched: list[Any] = []
    for name, mod in list(sys.modules.items()):
        if name.startswith("planner_engine") and getattr(mod, "project_fixed", None) is original:
            mod.project_fixed = counted
            patched.append(mod)
    try:
        yield counter
    finally:
        for mod in patched:
            mod.project_fixed = original


def operations(scenario: Scenario, rules: Sequence[TaxRules]) -> dict[str, Callable[[], object]]:
    ops: dict[str, Callable[[], object]] = {
        "project": lambda: project(scenario, rules),
        "compare_claiming": lambda: compare_claiming(scenario, rules),
        "analyze_levers": lambda: analyze_levers(scenario, rules),
        "recommend": lambda: recommend(
            scenario, rules, history(), RecommendRequest.model_validate(RECOMMEND_REQUEST)
        ),
    }
    return ops


def time_op(fn: Callable[[], object], repeats: int = 3) -> tuple[float, int]:
    """Best wall time of `repeats` runs, and the project calls one run makes."""
    best = float("inf")
    calls = 0
    for _ in range(repeats):
        with count_project_calls() as counter:
            t0 = time.perf_counter()
            fn()
            best = min(best, time.perf_counter() - t0)
        calls = counter[0]
    return best, calls


def profile_top(fn: Callable[[], object], limit: int = 20) -> str:
    pr = cProfile.Profile()
    pr.enable()
    fn()
    pr.disable()
    import io

    out = io.StringIO()
    pstats.Stats(pr, stream=out).sort_stats("cumulative").print_stats(limit)
    return out.getvalue()


def run_benchmark(
    scenario: Scenario, rules: Sequence[TaxRules], *, repeats: int = 3
) -> list[tuple[str, float, int]]:
    return [(name, *time_op(fn, repeats)) for name, fn in operations(scenario, rules).items()]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-profile", action="store_true")
    ap.add_argument("--repeats", type=int, default=3)
    args = ap.parse_args()
    rules = load_rules()
    scenario = Scenario.model_validate(bench_data())
    print(
        f"bench scenario: {scenario.start_year}-{scenario.end_year or 'life'}, "
        f"{len(scenario.accounts)} accounts, {len(scenario.properties)} properties"
    )
    print(f"recommend request: {RECOMMEND_REQUEST}")
    print(f"{'operation':<20}{'seconds':>10}{'project calls':>16}")
    for name, secs, calls in run_benchmark(scenario, rules, repeats=args.repeats):
        print(f"{name:<20}{secs:>10.3f}{calls:>16}")
    # compare_claiming is a no-op while early-claim reinvest is on, so also time it on the sample.
    sample = Scenario.model_validate(sample_data())
    secs, calls = time_op(operations(sample, rules)["compare_claiming"], args.repeats)
    print(f"{'compare_claiming*':<20}{secs:>10.3f}{calls:>16}   * on the sample (reinvest off)")
    if not args.no_profile:
        ops = operations(scenario, rules)
        for name in ("project", "analyze_levers"):
            print(f"\n--- cProfile top 20 cumulative: {name} ---")
            print(profile_top(ops[name]))


if __name__ == "__main__":
    main()
