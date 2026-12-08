"""Print a short SHA-256 of the serialized output of each engine operation on the six synthetic
bench variants, so two checkouts can be compared (`diff` the outputs): performance work must not
change a number.

    .venv/bin/python scripts/equiv_hashes.py --root /path/to/other/checkout > other.txt
    .venv/bin/python scripts/equiv_hashes.py > here.txt

`--root` puts that checkout's `engine/` and `api/` first on the import path (default: this one).
Operations: project, levers, claiming, recommend (paths=2, seed=4, max_candidates=12; the
wall-clock `runtime_seconds` is blanked). SYNTHETIC scenarios only.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
ap.add_argument("ops", nargs="*", default=["project", "levers", "claiming", "recommend"])
args = ap.parse_args()
root = args.root.resolve()
sys.path[:0] = [str(root / "engine"), str(root / "api"), str(root / "scripts")]

import bench_engine as b  # noqa: E402

import planner_engine  # noqa: E402
from planner_api.simulation import history  # noqa: E402
from planner_engine.projection import Scenario, project  # noqa: E402
from planner_engine.recommend.advisor import recommend  # noqa: E402
from planner_engine.recommend.levers import analyze_levers, compare_claiming  # noqa: E402
from planner_engine.recommend.models import RecommendRequest  # noqa: E402

assert str(root) in str(planner_engine.__file__), planner_engine.__file__


def short(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def main() -> None:
    rules = b.load_rules()
    for name, data in b.variants().items():
        sc = Scenario.model_validate(data)
        out: list[tuple[str, str]] = []
        if "project" in args.ops:
            out.append(("project", short(project(sc, rules).model_dump_json())))
        if "levers" in args.ops:
            out.append(("levers", short(analyze_levers(sc, rules).model_dump_json())))
        if "claiming" in args.ops:
            out.append(("claiming", short(compare_claiming(sc, rules).model_dump_json())))
        if "recommend" in args.ops:
            req = RecommendRequest.model_validate(b.RECOMMEND_REQUEST)
            r = recommend(sc, rules, history(), req)
            r = r.model_copy(update={"runtime_seconds": None})
            out.append(("recommend", short(r.model_dump_json())))
        print(name, *[f"{k}={v}" for k, v in out], flush=True)


main()
