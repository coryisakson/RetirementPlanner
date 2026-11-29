"""Golden federal-tax households: tests/golden/*.yaml, each with its citation or hand calculation.

`expected` keys are dotted paths into `TaxResult` (mapping keys allowed, e.g. `qdcg.lines.18`);
every listed value must match exactly (Decimal comparison, so to the cent where given).
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
import yaml

from planner_engine.rules import TaxRules, load_rules_file
from planner_engine.rules.loader import _DecimalLoader
from planner_engine.tax import TaxInput, TaxResult, compute_federal_tax

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = sorted((ROOT / "tests" / "golden").glob("*.yaml"))


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def _load(path: Path) -> dict[str, Any]:
    data = yaml.load(path.read_text(encoding="utf-8"), Loader=_DecimalLoader)
    assert isinstance(data, dict)
    return data


def _resolve(result: TaxResult, dotted: str) -> Any:
    node: Any = result
    for part in dotted.split("."):
        node = node[part] if isinstance(node, dict) else getattr(node, part)
    return node


def test_enough_golden_households() -> None:
    assert len(GOLDEN) >= 12
    statuses = {_load(p)["input"]["filing_status"] for p in GOLDEN}
    assert statuses == {"single", "mfj", "mfs", "hoh", "qss"}


@pytest.mark.parametrize("path", GOLDEN, ids=[p.stem for p in GOLDEN])
def test_golden_household(path: Path, rules: TaxRules) -> None:
    case = _load(path)
    source = case["source"]
    assert source["kind"] in {"irs_example", "hand_calculation"}
    assert source["citations"], "every golden case cites its source"
    assert all("https://" in c for c in source["citations"])
    assert case["hand_calculation"].strip(), "write the calculation out step by step"

    result = compute_federal_tax(TaxInput.model_validate(case["input"]), rules)
    mismatches = []
    for key, want in case["expected"].items():
        got = _resolve(result, key)
        if isinstance(want, (int, Decimal)) and not isinstance(want, bool):
            ok = got is not None and Decimal(got) == Decimal(want)
        else:
            ok = got == want
        if not ok:
            mismatches.append(f"{key}: expected {want}, got {got}")
    assert not mismatches, "\n".join(mismatches)
