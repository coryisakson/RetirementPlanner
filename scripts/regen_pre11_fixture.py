"""Rewrite tests/fixtures/pre11_sample.json with the engine as checked out.

    .venv/bin/python scripts/regen_pre11_fixture.py

Only for an intentional result change (document it in the commit and docs/PERFORMANCE.md).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "engine"), str(ROOT / "api")]

import test_survivor_years as t  # noqa: E402
from planner_api.projection import verified_rules  # noqa: E402
from planner_api.sample import sample_scenario  # noqa: E402

rules = verified_rules(ROOT / "rules")
conv = sample_scenario()
conv["strategy"]["roth_conversion"] = {"kind": "fill_to_bracket", "ceiling": "bracket_22"}
stuttgart = sample_scenario()
stuttgart["location_timeline"] = [{"location_id": "de-stuttgart", "start_year": 2031}]
got = {
    "sample": t._fingerprint(sample_scenario(), rules),
    "sample_conversions_22": t._fingerprint(conv, rules),
    "sample_stuttgart_2031": t._fingerprint(stuttgart, rules),
}
(ROOT / "tests" / "fixtures" / "pre11_sample.json").write_text(
    json.dumps(got, indent=1, sort_keys=True) + "\n"
)
