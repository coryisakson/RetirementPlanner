"""L2: the AI prompt for a new location profile: self-contained, safe-default rules stated as hard
rules, the schema embedded, the place details at the end, under about 14k characters."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.location_prompt import (
    ISO_COUNTRIES,
    PlaceRequest,
    build_location_prompt,
    compact_json,
    suggested_id,
    trimmed_example,
)
from planner_api.location_schema import (
    PROMPT_HIDDEN_FIELDS,
    PROMPT_HIDDEN_OBJECTS,
    compact_schema,
)
from planner_api.locations import EXAMPLE_ID, seeds
from planner_api.main import create_app

SCHEMA_FILE = Path(__file__).resolve().parents[1] / "docs" / "location-profile.schema.json"
MAX_CHARS = 14_000


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _prompt(**kw: str) -> str:
    place = PlaceRequest(
        **{"place": "Boise, Idaho", "country": "US", "region": "ID", "level": "city", **kw}
    )
    return build_location_prompt(place, trimmed_example(seeds()[EXAMPLE_ID]))


def test_prompt_states_task_level_and_place() -> None:
    p = _prompt(currency="usd")
    assert "ONE JSON object" in p and "not tax advice" in p
    assert "Reply with the JSON only, in one code block" in p
    assert "us-id-boise" in p and "ISO 3166-1 alpha-2" in p and "ISO 4217" in p
    assert "levies its own income tax" in p
    tail = p[p.index("PLACE DETAILS") :]
    for detail in ("Boise, Idaho", "Level: city", "Country: US", "Region: ID", "Currency: USD"):
        assert detail in tail
    assert tail.rstrip().endswith("Reply with the JSON object now.")


def test_prompt_contains_every_safe_default_rule() -> None:
    p = _prompt()
    for rule in (
        "Never invent a number",
        '{"value": null, "todo": "TODO(verify) <what is missing>"}',
        "are null: local_tax,\n   special_regime, inheritance",
        "asset_taxes and living_cost keep the schema defaults",
        "multiplier 1, extra_annual 0",
        "us_cliffs",
        '"alaska" for Alaska, "hawaii" for\n   Hawaii',
        "medicaid_expansion is a leaf",
        "us_resident false",
        "feie_housing_location null",
        '"kind": "fixed_annual"',
        "unknown: add later",
        "Provided by AI chat (unverified): <name of the official page you relied on>",
        '"verified": false (never true)',
        '"estimate": true',
        "Percentages are fractions (0.05 = 5%)",
        "start-year\n   dollars",
        'End "notes" with a short list of what you could not resolve',
    ):
        assert rule in p, rule


def test_prompt_embeds_the_checked_in_schema_and_example() -> None:
    p = _prompt()
    checked_in = json.loads(SCHEMA_FILE.read_text())
    assert compact_json(compact_schema(checked_in)) in p
    for owner, node in [("LocationProfile", checked_in), *checked_in["$defs"].items()]:
        if owner in PROMPT_HIDDEN_OBJECTS:  # health estimates are user-entered, not model-filled
            assert owner not in compact_schema(checked_in)
            continue
        for field in node.get("properties", {}):
            if (owner, field) in PROMPT_HIDDEN_FIELDS:
                continue
            assert (
                field in compact_schema(checked_in)[owner]
                or f"{field}*" in compact_schema(checked_in)[owner]
            )
    assert compact_json(trimmed_example(seeds()[EXAMPLE_ID])) in p


@pytest.mark.parametrize("level", ["country", "state", "city"])
def test_prompt_length_and_levels(level: str) -> None:
    p = _prompt(level=level)
    assert len(p) <= MAX_CHARS
    assert f'level is "{level}"' in p or f'At level "{level}"' in p


def test_suggested_ids() -> None:
    def sid(**kw: str) -> str:
        return suggested_id(PlaceRequest(**kw))  # type: ignore[arg-type]

    assert sid(place="Boise, Idaho", country="US", region="ID", level="city") == "us-id-boise"
    assert sid(place="Idaho", country="US", region="ID", level="state") == "us-id"
    assert sid(place="Italy", country="IT", level="country") == "it"
    assert sid(place="Zürich", country="CH", region="ZH", level="city") == "ch-zh-zurich"


def test_ai_kit_prompt_and_validation(client: TestClient) -> None:
    ok = client.get(
        "/api/locations/ai-kit",
        params={"place": "Sulmona", "country": "it", "level": "city", "currency": "eur"},
    )
    assert ok.status_code == 200
    body = ok.json()
    assert "Sulmona" in body["prompt"] and "Currency: EUR" in body["prompt"]
    assert compact_json(compact_schema(body["schema"])) in body["prompt"]
    for bad in (
        {"place": "X", "country": "US", "level": "county"},
        {"place": "X", "country": "ZZ", "level": "city"},
        {"place": "X", "country": "USA", "level": "city"},
        {"place": "", "country": "US", "level": "city"},
        {"place": "X", "country": "US", "level": "city", "currency": "DOLLARS"},
    ):
        assert client.get("/api/locations/ai-kit", params=bad).status_code == 422, bad


PLACE_LISTS = Path(__file__).resolve().parents[1] / "web" / "src" / "data" / "placeLists.json"


def test_country_codes_are_whole_codes_and_match_the_web_list() -> None:
    """Every code is two letters (Andorra and the UAE were once joined as "ADAE" and rejected),
    and the Ask an AI chat country list offers exactly the codes the server accepts (L-S6)."""
    assert all(len(c) == 2 for c in ISO_COUNTRIES)
    assert {"AD", "AE"} <= ISO_COUNTRIES
    web = json.loads(PLACE_LISTS.read_text(encoding="utf-8"))
    assert set(web["currencies"]) == ISO_COUNTRIES
    for code, currency in web["currencies"].items():
        assert currency is None or (len(currency) == 3 and currency.isupper()), code
    for code in web["regions"]:
        assert code in ISO_COUNTRIES


def test_ai_kit_accepts_andorra(client: TestClient) -> None:
    ok = client.get(
        "/api/locations/ai-kit",
        params={"place": "Andorra", "country": "AD", "level": "country", "currency": "EUR"},
    )
    assert ok.status_code == 200
