"""Location timeline check against a running server (`make run DATA_DIR=<tmp> PORT=8765`).

Compares the sample plan under: McCall throughout; McCall to 2035 then Sulmona (as seeded, and
with the 7% regime checklist ticked); McCall to 2035 then Stuttgart. Prints the comparison, the
blocked values, and stores the comparison on a saved plan. Usage:
    python tests/e2e_locations.py http://127.0.0.1:8765
"""

from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from typing import Any


def call(base: str, path: str, body: Any = None, method: str | None = None) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        base + path,
        data=data,
        method=method or ("POST" if data is not None else "GET"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as err:
        raise SystemExit(f"{path}: HTTP {err.code} {err.read()[:500]!r}") from None


def money(v: str | None) -> str:
    return "-" if v is None else f"{float(v):>12,.0f}"


def table(title: str, cmp: dict[str, Any]) -> None:
    print(f"\n== {title}")
    cols = [
        ("US tax", "lifetime_us_tax"),
        ("local tax", "lifetime_local_tax"),
        ("credits", "lifetime_foreign_tax_credit"),
        ("health abroad", "lifetime_local_health_cost"),
        ("ACA credit", "lifetime_aca_credit"),
        ("after-tax end", "after_tax_ending_balance"),
    ]
    print(f"{'timeline':44}" + "".join(f"{c:>14}" for c, _ in cols))
    for r in cmp["rows"]:
        if r["ran"]:
            print(f"{r['label']:44}" + "".join(f"{money(r[k]):>14}" for _, k in cols))
        else:
            print(f"{r['label']:44}  BLOCKED: {'; '.join(r['blocked_paths']) or r['blocked']}")
    print("->", cmp["reason"])


def main(base: str) -> None:
    sample = call(base, "/api/projection/sample")
    ids = {p["id"]: p for p in sample["locations"]}
    assert set(ids) == {"us-id-mccall", "it-sulmona", "de-stuttgart"}, ids.keys()
    mc = {"location_id": "us-id-mccall", "start_year": 2026}

    def cands() -> list[dict[str, Any]]:
        return [
            {"label": "McCall forever", "timeline": [mc]},
            {
                "label": "McCall to 2035, then Sulmona",
                "timeline": [mc, {"location_id": "it-sulmona", "start_year": 2036}],
            },
            {
                "label": "McCall to 2035, then Stuttgart",
                "timeline": [mc, {"location_id": "de-stuttgart", "start_year": 2036}],
            },
        ]

    seeded = call(base, "/api/strategies/timelines", {"scenario": sample, "candidates": cands()})
    table("Sample plan, seeded profiles as shipped (full horizon)", seeded)

    ticked = json.loads(json.dumps(sample))
    for p in ticked["locations"]:
        if p.get("special_regime"):
            for item in p["special_regime"]["checklist"]:
                item["ticked"] = True
    full = call(base, "/api/strategies/timelines", {"scenario": ticked, "candidates": cands()})
    table("7% regime checklist ticked (full horizon)", full)
    short = {**ticked, "end_year": 2045}
    to2045 = call(base, "/api/strategies/timelines", {"scenario": short, "candidates": cands()})
    table("7% regime checklist ticked, horizon to 2045 (last regime year)", to2045)

    plan = call(base, "/api/plans", {"name": "e2e locations", "scenario": ticked})
    stored = call(base, f"/api/plans/{plan['id']}/versions/1/timelines", {})
    again = call(base, f"/api/plans/{plan['id']}/versions/1/timelines")
    assert again == stored, "stored timeline comparison differs"
    lib = call(base, "/api/locations")
    print(f"\nlibrary: {len(lib)} profiles; stored comparison for plan {plan['id']} OK")
    print("OK")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8765")
