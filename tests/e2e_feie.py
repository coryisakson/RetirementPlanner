"""FEIE checkbox check against a running server (`make run DATA_DIR=<tmp> PORT=8765`).

The sample plan in Stuttgart with both people's Form 2555 boxes checked, in two cases:
- "with wages": Stuttgart from 2026, while Alex still works (to mid-2030);
- "retired": McCall to 2035, then Stuttgart from 2036 (nobody has wages).
Prints, per year abroad, what FEIE excludes and the tax with vs without it, then saves the wage
case as a plan and compares it with itself "without FEIE". Usage:
    python tests/e2e_feie.py http://127.0.0.1:8765
"""

from __future__ import annotations

import copy
import sys
from typing import Any

from e2e_locations import call


def money(v: str | None) -> str:
    return "-" if v is None else f"{float(v):>11,.0f}"


def checked(sample: dict[str, Any], timeline: list[dict[str, Any]]) -> dict[str, Any]:
    s = copy.deepcopy(sample)
    s["assumptions"]["fx"] = {**s["assumptions"].get("fx", {}), "EUR": "1.10"}
    for seg in timeline:
        if seg["location_id"] == "de-stuttgart":
            seg["feie"] = {"taxpayer": {"claim_feie": True}, "spouse": {"claim_feie": True}}
    s["location_timeline"] = timeline
    return s


def report(title: str, result: dict[str, Any], last: int) -> None:
    print(f"\n== {title}")
    print(
        f"{'year':>5} {'wages':>11} {'excluded':>11} {'Alex':>11} {'Sam':>11} {'stacking':>11}"
        f" {'fed with':>11} {'fed w/o':>11} {'FTC with':>11} {'FTC w/o':>11} {'saved':>11}"
    )
    for r in result["rows"]:
        f = r.get("feie")
        if f is None or r["year"] > last:
            continue
        per = {p["owner"]: p for p in f["people"]}
        print(
            f"{r['year']:>5} {money(r['income']['wages'])} {money(f['excluded'])}"
            f" {money(per['taxpayer']['exclusion'])} {money(per['spouse']['exclusion'])}"
            f" {money(f['stacking_effect'])} {money(f['federal_tax'])}"
            f" {money(f['federal_tax_without'])} {money(f['foreign_tax_credit'])}"
            f" {money(f['foreign_tax_credit_without'])} {money(f['tax_saved'])}"
        )
    s = result["summary"]
    print(f"lifetime excluded {money(s['lifetime_feie_exclusion'])}; FEIE years {s['feie_years']}")
    warned = {
        p["warning"][:60]
        for r in result["rows"]
        if r.get("feie")
        for p in r["feie"]["people"]
        if p["warning"]
    }
    print(f"warnings: {sorted(warned)}")


def main(base: str) -> None:
    sample = call(base, "/api/projection/sample")
    mc = {"location_id": "us-id-mccall", "start_year": 2026}
    wages = checked(sample, [{"location_id": "de-stuttgart", "start_year": 2026}])
    retired = checked(sample, [mc, {"location_id": "de-stuttgart", "start_year": 2036}])
    rw = call(base, "/api/projection/run", wages)
    report("With wages: Stuttgart from 2026, both boxes checked", rw, 2033)
    rr = call(base, "/api/projection/run", retired)
    report("Retired: McCall to 2035, Stuttgart from 2036, both boxes checked", rr, 2040)
    assert all(r["feie"]["excluded"] == "0" for r in rr["rows"] if r.get("feie")), (
        "a retired household must exclude $0"
    )

    plan = call(base, "/api/plans", {"name": "e2e FEIE", "scenario": wages})
    items = [
        {"plan_id": plan["id"], "version": 1},
        {"plan_id": plan["id"], "version": 1, "without_feie": True},
    ]
    cmp = call(base, "/api/compare", {"items": items})["comparison"]
    print(f"\n== Compare: {' | '.join(cmp['columns'])}")
    for m in cmp["metrics"]:
        if m["key"] in ("lifetime_tax", "lifetime_federal_tax", "lifetime_feie_exclusion"):
            print(f"{m['label'][:52]:52}" + "".join(f"{money(v):>14}" for v in m["values"]))
    for y in cmp["feie_years"][:6]:
        print(f"{y['year']}: US+local " + " vs ".join(money(v) for v in y["us_and_local_tax"]))
    print("OK")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765")
