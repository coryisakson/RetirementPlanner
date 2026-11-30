"""Local run check against a server started with `make run DATA_DIR=<tmp> PORT=8765`.

POSTs the sample plan with each strategy and prints the lifetime tax comparison, the RMD tax
threshold and the lever recommendation. Usage: python tests/e2e_strategies.py http://127.0.0.1:8765
"""

from __future__ import annotations

import json
import sys
import time
import urllib.request
from typing import Any

STRATEGIES: dict[str, dict[str, Any]] = {
    "baseline": {"withdrawal": {"kind": "baseline"}},
    "proportional": {"withdrawal": {"kind": "proportional"}},
    "pretax_first": {"withdrawal": {"kind": "pretax_first"}},
    "bracket_fill_12": {"withdrawal": {"kind": "bracket_fill", "ceiling": "bracket_12"}},
    "bracket_fill_12_past_need": {
        "withdrawal": {"kind": "bracket_fill", "ceiling": "bracket_12", "fill_beyond_need": True}
    },
    "conv_irmaa_tier_1": {
        "roth_conversion": {"kind": "fill_to_threshold", "threshold": "irmaa_tier_1"}
    },
    "conv_25k": {"roth_conversion": {"kind": "fixed", "amount": "25000"}},
    "ltcg_harvest": {"ltcg_harvest": True},
    "tax_minimizing": {"withdrawal": {"kind": "tax_minimizing"}},
}


def call(base: str, path: str, body: Any | None = None) -> Any:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        base + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="GET" if body is None else "POST",
    )
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.loads(r.read())


def main(base: str) -> None:
    sample = call(base, "/api/projection/sample")
    print(f"{'strategy':28} {'fed tax':>10} {'cliff':>9} {'score':>10} {'ending':>12} secs")
    for name, strategy in STRATEGIES.items():
        t = time.time()
        r = call(base, "/api/strategies/run", {"scenario": sample, "strategy": strategy})
        s = r["summary"]
        print(
            f"{name:28} {float(s['lifetime_federal_tax']):>10,.0f} "
            f"{float(s['lifetime_cliff_costs']):>9,.0f} {float(s['score']):>10,.0f} "
            f"{float(s['ending_balance']):>12,.0f} {time.time() - t:4.1f}"
        )
        if name == "baseline":
            rmd = r["rmd_outlook"]
            print(
                f"  RMD threshold: first RMD {rmd['first_rmd_year']}, threshold balance "
                f"{float(rmd['threshold_balance']):,.0f}, RMD alone over the zone from "
                f"{rmd['threshold_year']}"
            )
        if r.get("strategy_search"):
            print("  " + r["strategy_search"]["reason"])
    plan = call(base, "/api/plans", {"name": "E2E strategies", "scenario": sample})
    levers = call(base, f"/api/plans/{plan['id']}/versions/1/levers", {})
    print("Levers (stored):", levers["reason"])


if __name__ == "__main__":
    main(sys.argv[1])
