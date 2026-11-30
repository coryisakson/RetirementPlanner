"""End-to-end persistence check against a running server (stdlib only; not collected by pytest).

make run DATA_DIR=$(mktemp -d) PORT=8765            # terminal 1
make e2e-persistence PORT=8765 E2E=create           # create a plan, save v2, diff, export
# stop the server, start it again on the same DATA_DIR
make e2e-persistence PORT=8765 E2E=check            # data is still there; import round trip
"""

from __future__ import annotations

import json
import sys
import urllib.request
from typing import Any


def call(base: str, method: str, path: str, body: Any = None) -> tuple[Any, dict[str, str]]:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req) as res:
        return json.loads(res.read() or b"null"), dict(res.headers)


def show(title: str, value: Any) -> None:
    print(f"== {title}")
    print(json.dumps(value, indent=None))


def create(base: str) -> None:
    sample, _ = call(base, "GET", "/api/projection/sample")
    plan, _ = call(
        base, "POST", "/api/plans", {"name": "E2E plan", "note": "baseline", "scenario": sample}
    )
    pid = plan["id"]
    show(
        "create plan (version 1 = sample)",
        {"id": pid, "name": plan["name"], "versions": plan["versions"]},
    )

    s2 = json.loads(json.dumps(sample))
    s2["spending"]["annual"] = "95000.00"
    s2["assumptions"]["inflation"] = "0.03"
    v2, _ = call(
        base,
        "POST",
        f"/api/plans/{pid}/versions",
        {"note": "leaner, higher inflation", "scenario": s2},
    )
    show("save version 2", {k: v2[k] for k in ("number", "note", "created_at")})

    diff, _ = call(base, "GET", f"/api/plans/{pid}/diff?a=1&b=2&results=true")
    show("diff v1 vs v2: field changes", diff["changes"])
    show("diff v1 vs v2: headline results", diff["results"])

    export, headers = call(base, "GET", f"/api/plans/{pid}/export")
    show(
        "export",
        {
            "content-disposition": headers.get("content-disposition"),
            "format": export["format"],
            "export_version": export["export_version"],
            "versions": [
                {k: v[k] for k in ("number", "note", "schema_version")} for v in export["versions"]
            ],
        },
    )


def check(base: str) -> None:
    plans, _ = call(base, "GET", "/api/plans")
    show("after restart: plans", plans)
    pid = plans[0]["id"]
    v2, _ = call(base, "GET", f"/api/plans/{pid}/versions/2")
    show(
        "after restart: version 2 inputs",
        {
            "note": v2["note"],
            "spending": v2["scenario"]["spending"]["annual"],
            "inflation": v2["scenario"]["assumptions"]["inflation"],
        },
    )
    export, _ = call(base, "GET", f"/api/plans/{pid}/export")
    imported, _ = call(base, "POST", "/api/plans/import", export)
    again, _ = call(base, "GET", f"/api/plans/{imported['id']}/export")

    def strip(e: dict[str, Any]) -> dict[str, Any]:
        return {**e, "exported_at": None, "plan": {**e["plan"], "created_at": None}}

    show(
        "after restart: import as a new plan",
        {"new_id": imported["id"], "round_trip_equal": strip(again) == strip(export)},
    )
    plans, _ = call(base, "GET", "/api/plans")
    show("plans now", [{k: p[k] for k in ("id", "name", "version_count")} for p in plans])


if __name__ == "__main__":
    base, mode = sys.argv[1], sys.argv[2]
    {"create": create, "check": check}[mode](base)
