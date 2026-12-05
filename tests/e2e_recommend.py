"""Recommendations against a running server (`make run DATA_DIR=<tmp> PORT=8765`).

`python tests/e2e_recommend.py http://127.0.0.1:8765 [paths] [scenario.json]` creates a plan from
the sample (or from the scenario file), runs the recommendations with the default (balanced)
weights, then with the "Safety first" preset, and prints each decision's choice, reason,
runner-up and gap, the runtime and the truncation flag, then the diff between the two runs.
"""

from __future__ import annotations

import json
import sys
import time
import urllib.request
from typing import Any


def call(base: str, method: str, path: str, body: Any = None) -> Any:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        base + path, data=data, method=method, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=900) as r:
        return json.loads(r.read())


def wait(base: str, run: dict[str, Any]) -> dict[str, Any]:
    while run["status"] in ("queued", "running"):
        time.sleep(2)
        run = call(base, "GET", f"/api/recommend/jobs/{run['id']}")
    if run["status"] != "done":
        raise SystemExit(f"run {run['id']} {run['status']}: {run['error']}")
    return run


def show(run: dict[str, Any]) -> None:
    r = run["result"]
    print(
        f"\n=== run {run['id']} weights {run['weights']}: {r['evaluations']} candidates x "
        f"{r['snapshot']['paths']} paths, seed {r['snapshot']['seed']}, runtime "
        f"{r['runtime_seconds']} s, truncated={r['truncated']} {r['truncated_reason'] or ''}"
    )
    print(f"score as entered {r['reference_score']} -> recommended {r['recommended_score']}")
    sections = [("WORKING", r["working"]["decisions"])] + [
        (f"RETIREMENT {c['name']} {c['first_year']}-{c['last_year']}", c["decisions"])
        for c in r["retirement"]
    ]
    for title, decisions in sections:
        print(f"-- {title}")
        for d in decisions:
            if d["status"] == "not_applicable":
                print(f"   {d['title']}: n/a ({d['not_applicable']})")
                continue
            flag = " [CLOSE CALL]" if d["close_call"] else ""
            print(
                f"   {d['title']}: {d['chosen_label']}{flag}\n"
                f"      runner-up {d['runner_up_label']}, gap {d['score_gap']} "
                f"({d['relative_gap']})\n      {d['reason']}"
            )
    print(f"-- bridge: {r['working']['bridge']['explanation']}")


def main() -> None:
    base = sys.argv[1].rstrip("/")
    paths = int(sys.argv[2]) if len(sys.argv) > 2 else 100
    if len(sys.argv) > 3:
        with open(sys.argv[3]) as f:
            sample = json.load(f)
    else:
        sample = call(base, "GET", "/api/projection/sample")
    plan = call(base, "POST", "/api/plans", {"name": "Recommendations e2e", "scenario": sample})
    pid = plan["id"]
    presets = call(base, "GET", "/api/recommend/presets")
    print(f"workers {presets['workers']}, max seconds {presets['max_seconds']}")
    url = f"/api/plans/{pid}/versions/1/recommend"
    first = wait(base, call(base, "POST", url, {"paths": paths}))
    show(first)
    body = {"paths": paths, "weights": presets["presets"]["safety_first"]}
    second = wait(base, call(base, "POST", f"/api/plans/{pid}/versions/1/recommend", body))
    show(second)
    diff = call(base, "GET", f"/api/recommend/jobs/{second['id']}/diff")
    print(f"\n=== diff: {diff['summary']}, score change {diff['score_change']}")
    for c in diff["decisions"]:
        if c["changed"]:
            print(f"   {c['title']}: {c['old']} -> {c['new']}")
    history = call(base, "GET", f"/api/plans/{pid}/recommendations")
    print(f"history: {[(h['id'], h['version'], h['status']) for h in history]}")


if __name__ == "__main__":
    main()
