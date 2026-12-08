"""L1: the complete location-profile JSON Schema (docs/location-profile.schema.json) and the AI kit
endpoint. The checked-in file must equal the generated one, and every field needs a description."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.location_schema import compact_schema, location_schema, schema_text
from planner_api.main import create_app

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_FILE = ROOT / "docs" / "location-profile.schema.json"


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def test_checked_in_schema_matches_generated() -> None:
    assert SCHEMA_FILE.read_text() == schema_text(), (
        "run: .venv/bin/python scripts/export_location_schema.py"
    )


def test_every_field_has_a_description() -> None:
    schema = location_schema()
    missing: list[str] = []
    for owner, node in [("LocationProfile", schema), *schema["$defs"].items()]:
        if not node.get("description"):
            missing.append(owner)
        for name, prop in node.get("properties", {}).items():
            if not prop.get("description"):
                missing.append(f"{owner}.{name}")
    assert missing == []


def test_schema_keeps_refs_and_leaf_shape() -> None:
    schema = location_schema()
    assert schema["properties"]["medicaid_expansion"]["$ref"].startswith("#/$defs/")
    assert "medicaid_expansion" in schema["required"]
    assert "BoolLeaf" in schema["$defs"] and "ProfileLeaf" in schema["$defs"]
    assert not any(k.startswith("ProfileLeaf_") for k in schema["$defs"])


def test_ai_kit_endpoint(client: TestClient) -> None:
    r = client.get(
        "/api/locations/ai-kit",
        params={"place": "Boise, Idaho", "country": "US", "region": "ID", "level": "city"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["schema"] == location_schema()
    assert body["example"]["id"] == "us-id-mccall"
    assert "Boise, Idaho" in body["prompt"]
    assert json.dumps(compact_schema(body["schema"]), separators=(",", ":")) in body["prompt"]
