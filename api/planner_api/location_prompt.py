"""The prompt a user pastes into an AI chat to get a location profile."""

from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, Field

from planner_api.location_schema import location_schema
from planner_engine.locations import LocationProfile

Level = Literal["country", "state", "city"]


class PlaceRequest(BaseModel):
    place: str = Field(min_length=1, max_length=120)
    country: str = Field(pattern=r"^[A-Za-z]{2}$")
    region: str | None = Field(default=None, max_length=40)
    currency: str | None = Field(default=None, pattern=r"^[A-Za-z]{3}$")
    level: Level = "city"


def compact_json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


_DROP_KEYS = frozenset({"cross_check", "cross_check_url", "treaty_source"})
_NOTE_MAX = 120


def _trim(node: Any) -> Any:
    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            if k in _DROP_KEYS or v is None or v == {} or v == []:
                continue
            if k in ("note", "assumption", "treaty_note") and isinstance(v, str):
                v = v if len(v) <= _NOTE_MAX else v[: _NOTE_MAX - 1].rstrip() + "..."
            out[k] = _trim(v)
        return out
    if isinstance(node, list):
        return [_trim(v) for v in node]
    return node


def trimmed_example(profile: LocationProfile) -> dict[str, Any]:
    """A seed profile as plain JSON with nulls, long notes and cross-check fields cut."""
    full = profile.model_dump(mode="json")
    trimmed: dict[str, Any] = _trim(full)
    trimmed["medicaid_expansion"] = full["medicaid_expansion"]
    return trimmed


def build_location_prompt(place: PlaceRequest, example: dict[str, Any]) -> str:
    return "\n".join(
        [
            f"Place: {place.place}; level: {place.level}; country: {place.country.upper()}",
            "Schema:",
            compact_json(location_schema()),
            "Example:",
            compact_json(example),
        ]
    )
