"""Local run check against a server started with `make run DATA_DIR=<tmp> PORT=8765`.

Saves the sample plan, runs the Roth-conversion optimizer with "stay under IRMAA tier 1" as a
background job (polling its progress), prints the schedule, lifetime tax against the plan as
entered and the best 9a lever, the runtime, then applies it (a new version) and compares the
two versions. Usage: python tests/e2e_optimizer.py http://127.0.0.1:8765 [ending_value_weight]
"""

from __future__ import annotations

import json
import sys
import time
import urllib.request
from typing import Any


def call(base: str, path: str, body: Any | None = None, method: str | None = None) -> Any:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        base + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method=method or ("GET" if body is None else "POST"),
    )
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.loads(r.read())


def money(x: str | float) -> str:
    return f"{float(x):>12,.0f}"


def main(base: str, weight: str = "0") -> None:
    sample = call(base, "/api/projection/sample")
    plan = call(base, "/api/plans", {"name": "Step 10 e2e", "scenario": sample})
    pid = plan["id"]
    request = {"limits": {"irmaa_tier": 1}, "ending_value_weight": weight}
    t = time.time()
    job = call(base, f"/api/plans/{pid}/versions/1/optimize", request)
    while job["status"] in ("queued", "running"):
        time.sleep(2)
        job = call(base, f"/api/optimizer/jobs/{job['id']}")
        print(f"  {time.time() - t:5.0f}s  {job['status']:8} {job['evaluations']} runs", flush=True)
    secs = time.time() - t
    if job["status"] != "done":
        raise SystemExit(f"optimizer failed: {job['error']}")
    r = job["result"]
    print(f"\nRuntime {secs:.1f}s, {r['evaluations']} engine runs, truncated: {r['truncated']}")
    print(f"Constraints: {r['limits_text']}; verified: {r['verified']}; breaches: {r['breaches']}")
    print(f"Reason: {r['reason']}\n")
    print(
        f"{'year':>4} {'action':>10} {'convert':>12} {'IRMAA MAGI':>12} {'limit':>12} "
        f"{'fed tax':>12}"
    )
    for y in r["schedule"]:
        if float(y["conversion"]) > 0 or y["year"] in r["years"]:
            lim = next(iter(y["limits"].values()), None)
            print(
                f"{y['year']:>4} {y['action']:>10} {money(y['conversion'])} "
                f"{money(y['irmaa_magi'])} {money(lim) if lim else ' ' * 12} "
                f"{money(y['federal_tax'])}"
            )
    b, a = r["before"], r["after"]
    lever = r["best_lever"]
    print(f"\n{'':32} {'fed tax':>12} {'cliff':>12} {'objective':>12} {'after-tax end':>14}")
    print(
        f"{'plan as entered (no conv.)':32} {money(b['lifetime_federal_tax'])} "
        f"{money(b['lifetime_cliff_costs'])} {money(r['before_objective'])} "
        f"{money(b['after_tax_ending_balance'])}"
    )
    if lever:
        print(
            f"{'best 9a lever: ' + lever['label'][4:30]:32} {money(lever['lifetime_federal_tax'])} "
            f"{money(lever['lifetime_cliff_costs'])} {money(lever['objective'])} "
            f"{money(lever['after_tax_ending_balance'])}"
        )
    print(
        f"{'optimized':32} {money(a['lifetime_federal_tax'])} {money(a['lifetime_cliff_costs'])} "
        f"{money(r['after_objective'])} {money(a['after_tax_ending_balance'])}"
    )
    print(f"trade-off flag: {r['trade_off']}")
    v2 = call(base, f"/api/optimizer/jobs/{job['id']}/apply", {"label": "optimized"})
    print(f"\nApplied as version {v2['number']}: {v2['note']}")
    cmp = call(
        base,
        "/api/compare",
        {"items": [{"plan_id": pid, "version": 1}, {"plan_id": pid, "version": v2["number"]}]},
    )
    c = cmp["comparison"]
    print(f"Comparison: {c['reason']}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
