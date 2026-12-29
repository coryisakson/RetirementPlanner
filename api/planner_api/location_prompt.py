"""The prompt a user pastes into an AI chat to get a location profile.

`build_location_prompt` is the one place the text is written. It is self-contained (rules, the
compact schema, a worked example and the place details; no attachments) and states the safe
defaults as hard rules, so an AI that cannot resolve a value leaves it unknown instead of
inventing it. The app then checks and repairs the reply (`location_check.py`).
"""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from planner_api.location_schema import FIELD_GUIDE, compact_schema
from planner_engine.locations import LocationProfile

Level = Literal["country", "state", "city"]

# What a profile at each level stands for (shown in the prompt and the UI).
LEVEL_TEXT: dict[str, str] = {
    "country": "a whole country: the national income tax, national rules and typical costs",
    "state": (
        "one US state (or the equivalent first-level region abroad): its income tax, "
        "property tax and costs"
    ),
    "city": (
        "one city or town (only worth a profile when the city levies its own income tax or "
        "its costs differ a lot from the state): the state or country rules plus the city's own"
    ),
}

# ISO 3166-1 alpha-2 codes (the prompt and the profile `country` field use them).
_ISO_CODES = (
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR "
    "BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ "
    "EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW "
    "GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY "
    "KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV "
    "MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY "
    "QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG "
    "TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM "
    "ZW"
)
ISO_COUNTRIES = frozenset(_ISO_CODES.split())

AI_SOURCE_PREFIX = "Provided by AI chat (unverified): "


class PlaceRequest(BaseModel):
    place: str = Field(min_length=1, max_length=120)
    country: str = Field(pattern=r"^[A-Za-z]{2}$")  # checked against ISO_COUNTRIES below
    region: str | None = Field(default=None, max_length=40)
    currency: str | None = Field(default=None, pattern=r"^[A-Za-z]{3}$")
    level: Level = "city"

    @field_validator("country")
    @classmethod
    def _known_country(cls, v: str) -> str:
        if v.upper() not in ISO_COUNTRIES:
            raise ValueError(f"{v!r} is not an ISO 3166-1 alpha-2 country code")
        return v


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
    # Estimates are sourced by hand; a model filling a profile should not invent them.
    trimmed.get("health", {}).pop("estimates", None)
    return trimmed


def slugify(text: str) -> str:
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")


def suggested_id(place: PlaceRequest) -> str:
    """country, then region (state, city), then the place's first name part (city)."""
    parts = [place.country.lower()]
    if place.level != "country" and place.region:
        parts.append(slugify(place.region))
    if place.level == "city":
        parts.append(slugify(place.place.split(",")[0]))
    return "-".join(p for p in parts if p)


# Explained in the level paragraph already.
_IDENTITY_FIELDS = frozenset(
    f"LocationProfile.{f}" for f in ("id", "name", "country", "region", "currency")
)

_TASK = """\
You are helping fill in ONE location profile for a self-hosted retirement-and-tax estimator
(estimates only, not tax advice). Produce ONE JSON object for the place named at the end, in the
schema below. Reply with the JSON only, in one code block, with no commentary before or after."""

_LEVEL = """\
WHAT A PROFILE IS
A profile is one jurisdiction the household might live in. At level "{level}" it is
{level_text}. Fields: "id" a lowercase slug like us-id-boise (suggested: {slug}); "country"
the ISO 3166-1 alpha-2 code; "region" the state or province code (null for a country); "currency"
the ISO 4217 code. US federal tax is computed by the app; the profile holds only the place's own
local tax, property tax, health cost, living cost and inheritance tax."""

_RULES = f"""\
HARD RULES (safe defaults when you cannot resolve a value)
1. Never invent a number. Every value you do not know with confidence is the null leaf
   {{"value": null, "todo": "TODO(verify) <what is missing>"}}. A null blocks only the runs that
   need it, so unknown is always better than a guess.
2. Optional blocks the place does not have, or that you cannot resolve, are null: local_tax,
   special_regime, inheritance. asset_taxes and living_cost keep the schema defaults
   (living_cost.multiplier 1, extra_annual 0) unless the user gave figures below.
3. US places: health kind us_cliffs, us_resident true, fpl_area "alaska" for Alaska, "hawaii" for
   Hawaii, else "contiguous_48_and_dc". medicaid_expansion is a leaf: true or false only if you
   know it, else the null leaf.
4. Places outside the US: us_resident false, fpl_area "contiguous_48_and_dc",
   feie_housing_location null, medicaid_expansion the null leaf. health is an honest unknown:
   {{"kind": "fixed_annual", "minimum_annual": {{"value": null, "todo": "TODO(verify) yearly health
   cost per person"}}, "note": "unknown: add later"}} (a null value is allowed in kind fixed_annual
   but not in kind none); fill in a known kind instead only if every number is known. Say in
   notes that health is unknown.
5. Every value you DO state is a leaf with
   "source": "{AI_SOURCE_PREFIX}<name of the official page you relied on>"
   and "verified": false (never true). Mark a rate you are only estimating with
   "estimate": true.
6. Percentages are fractions (0.05 = 5%). Amounts are in the profile currency, in start-year
   dollars (today's money), never thousands-abbreviated. Dates are years (2026).
7. Use only fields of the schema. Leave out fields you have nothing for (they take defaults).
   A local_tax needs a treatment for all eight income types and at least one tax table.
8. End "notes" with a short list of what you could not resolve (one line, e.g. "Unresolved:
   state income tax rate; health cost.")."""

_NOTES = """\
HOW TO READ THE SCHEMA
Below, each object lists its fields as name: type; a trailing * marks a required field and
"= x" is the default. "Leaf" types are {"value": <type>, "source", "verified"} or the null leaf.
Field notes for the top level:
"""

_PLACE = """\
PLACE DETAILS
Name: {place}
Level: {level}
Country: {country}
Region: {region}
Currency: {currency}
Suggested id: {slug}
Reply with the JSON object now."""


def build_location_prompt(place: PlaceRequest, example: dict[str, Any]) -> str:
    slug = suggested_id(place)
    country = place.country.upper()
    top = "\n".join(
        f"- {key.split('.', 1)[1]}: {text}"
        for key, text in FIELD_GUIDE.items()
        if key.startswith("LocationProfile.") and key not in _IDENTITY_FIELDS
    )
    return "\n\n".join(
        [
            _TASK,
            _LEVEL.format(level=place.level, level_text=LEVEL_TEXT[place.level], slug=slug),
            _RULES,
            _NOTES + top,
            "SCHEMA (compact; the app checks your reply against the full one)\n"
            + compact_json(compact_schema()),
            "WORKED EXAMPLE (a US state-level profile; its sources are official URLs because a "
            "person verified them. YOUR values must use the AI-chat source form above.)\n"
            + compact_json(example),
            _PLACE.format(
                place=place.place,
                level=place.level,
                country=country,
                region=place.region or "(not given)",
                currency=(place.currency or "").upper() or "(not given: use the local currency)",
                slug=slug,
            ),
        ]
    )
