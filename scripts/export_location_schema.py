"""Write docs/location-profile.schema.json: the complete JSON Schema of a location profile.

    .venv/bin/python scripts/export_location_schema.py

A test fails when the checked-in file differs from this output, so a model or guide change
forces a regeneration (and the AI prompt, which embeds the schema, follows).
"""

from __future__ import annotations

import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / "engine"), str(root / "api")]

from planner_api.location_schema import schema_text  # noqa: E402

out = root / "docs" / "location-profile.schema.json"
out.write_text(schema_text())
print(f"wrote {out.relative_to(root)} ({out.stat().st_size} bytes)")
