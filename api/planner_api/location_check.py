"""Check and repair a location profile an AI chat produced (no database write).

`check_reply(text, taken_ids)` pulls the first JSON object out of a pasted reply, applies SAFE
repairs, validates the result with `LocationProfile` and reports what it changed, what is still
unknown and what is still wrong. A repair never makes up a value and never raises trust: a value
that is wrong or unreadable becomes the null leaf (`{"value": null, "todo": "TODO(verify) ..."}`)
and every value in an AI reply is kept marked "unverified" in its source text.

Repairs, in order: JSON extraction; upper-case `country`/`currency`; a missing
`medicaid_expansion` becomes the null leaf; each leaf (a `{value, source, verified}` object) gets a
source that says "Provided by AI chat (unverified): ..." and a date (its `verified` is never kept
as true); unknown keys are dropped; a leaf or block the validator rejects is replaced by the
null leaf / dropped to its default; the id is made a slug that no existing profile uses.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from datetime import date
from typing import Any

from pydantic import BaseModel, ValidationError

from planner_api.location_prompt import AI_SOURCE_PREFIX, slugify
from planner_api.location_schema import location_schema
from planner_engine.locations import LocationProfile
from planner_engine.locations.models import USER_SOURCE_PREFIX
from planner_engine.rules.models import TODO_MARKER
from planner_engine.rules.requirements import iter_leaves

MAX_ITERATIONS = 40
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
ID_MAX = 80


class Repair(BaseModel):
    path: str
    message: str


class Problem(BaseModel):
    path: str
    message: str


class Unresolved(BaseModel):
    path: str
    label: str
    affects: str
    kind: str  # "unknown" (null leaf), "estimate" or "dispute" (a set value with a TODO note)


class CheckResult(BaseModel):
    ok: bool
    profile: dict[str, Any] | None = None
    repairs: list[Repair]
    unresolved: list[Unresolved]
    errors: list[Problem]


def _leaf_fields() -> frozenset[str]:
    """Field names whose type is a sourced leaf (from the schema, so a model change follows)."""
    names: set[str] = set()
    for node in location_schema()["$defs"].values():
        for name, prop in node.get("properties", {}).items():
            refs = [prop.get("$ref", ""), *(p.get("$ref", "") for p in prop.get("anyOf", []))]
            if any(r.endswith("Leaf") for r in refs):
                names.add(name)
    names.add("medicaid_expansion")
    return frozenset(names)


LEAF_FIELDS = _leaf_fields()


def fmt_path(loc: Iterable[str | int]) -> str:
    out = ""
    for part in loc:
        out += f"[{part}]" if isinstance(part, int) else (f".{part}" if out else str(part))
    return out


def null_leaf(why: str) -> dict[str, Any]:
    return {"value": None, "todo": f"{TODO_MARKER} {why}"}


# --- extraction ----------------------------------------------------------------------------------


def _balanced_end(text: str, start: int) -> int | None:
    """Index just past the object that opens at `start`, or None if it never closes."""
    depth = 0
    in_string = False
    escaped = False
    for i in range(start, len(text)):
        c = text[i]
        if in_string:
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == '"':
                in_string = False
        elif c == '"':
            in_string = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i + 1
    return None


def extract_json_object(text: str) -> tuple[dict[str, Any] | None, str | None]:
    """The first balanced `{...}` in `text` that parses to an object, else (None, why)."""
    first_error: str | None = None
    truncated = False
    start = text.find("{")
    if start < 0:
        return None, "No JSON object found in the pasted text."
    while start >= 0:
        end = _balanced_end(text, start)
        if end is None:
            truncated = True
            break
        try:
            parsed = json.loads(text[start:end])
        except json.JSONDecodeError as exc:
            first_error = (
                first_error or f"The JSON could not be read: {exc.msg} (line {exc.lineno})."
            )
            start = text.find("{", start + 1)
            continue
        if isinstance(parsed, dict):
            return parsed, None
        start = text.find("{", end)
    if first_error:
        return None, first_error
    if truncated:
        return (
            None,
            "The JSON object is cut off (it never closes): ask the AI to continue or resend.",
        )
    return None, "No JSON object found in the pasted text."


# --- repairs -------------------------------------------------------------------------------------


class _Fixer:
    def __init__(self, data: dict[str, Any], taken_ids: set[str], today: date) -> None:
        self.data = data
        self.taken = taken_ids
        self.today = today
        self.repairs: list[Repair] = []
        self.entered: list[str] = []  # leaves given today's date as the date entered

    def note(self, path: str, message: str) -> None:
        self.repairs.append(Repair(path=path, message=message))

    # identity
    def identity(self) -> None:
        for key in ("country", "currency"):
            v = self.data.get(key)
            if isinstance(v, str) and v != v.strip().upper():
                self.data[key] = v.strip().upper()
                self.note(key, f"{key} upper-cased to {self.data[key]}.")
        raw = self.data.get("id")
        base = slugify(raw) if isinstance(raw, str) else ""
        if not base:
            base = slugify(str(self.data.get("name") or "")) or "new-place"
        base = base[: ID_MAX - 6].strip("-")
        pid = base
        n = 2
        while pid in self.taken:
            pid = f"{base}-{n}"
            n += 1
        if pid != raw:
            why = "already used by another profile" if base in self.taken else "made a slug"
            self.note("id", f"id {raw!r} {why}: now {pid!r}.")
        self.data["id"] = pid

    def medicaid(self) -> None:
        if self.data.get("medicaid_expansion") is None:
            self.data["medicaid_expansion"] = null_leaf("Medicaid expansion status not given")
            self.note(
                "medicaid_expansion",
                "medicaid_expansion was missing: set to unknown (Medicaid is then not evaluated).",
            )

    # leaves
    def leaves(self, node: Any, path: tuple[str | int, ...] = ()) -> None:
        if isinstance(node, dict):
            for key in list(node):
                here = (*path, key)
                if key in LEAF_FIELDS and node[key] is not None:
                    self.leaf(node, key, here)
                else:
                    self.leaves(node[key], here)
        elif isinstance(node, list):
            for i, item in enumerate(node):
                self.leaves(item, (*path, i))

    def leaf(self, parent: dict[str, Any], key: str, loc: tuple[str | int, ...]) -> None:
        where = fmt_path(loc)
        leaf = parent[key]
        if not isinstance(leaf, dict) or "value" not in leaf:
            parent[key] = null_leaf(f"AI gave {json.dumps(leaf)[:60]} without a source")
            self.note(where, f"{where} was not a {{value, source}} leaf: replaced with unknown.")
            return
        if leaf["value"] is None:
            if not isinstance(leaf.get("todo"), str) or TODO_MARKER not in leaf["todo"]:
                leaf["todo"] = f"{TODO_MARKER} value not given"
                self.note(where, f"{where} is unknown but had no TODO note: one added.")
            return
        source = leaf.get("source")
        if not isinstance(source, str) or not source.strip():
            leaf["source"] = f"{AI_SOURCE_PREFIX}source not given"
            self.note(where, f"{where} had a value but no source: marked 'source not given'.")
        elif source.startswith(AI_SOURCE_PREFIX):
            pass
        elif source.startswith(USER_SOURCE_PREFIX):
            leaf["source"] = f"{AI_SOURCE_PREFIX}{source.removeprefix(USER_SOURCE_PREFIX)}"
            self.note(
                where, f"{where} source rewritten to say it came from an AI chat (unverified)."
            )
        elif source.startswith("https://"):
            leaf["source"] = f"{AI_SOURCE_PREFIX}{source}"
            self.note(
                where, f"{where} cites a page but an AI reply is unverified: source marked as such."
            )
        else:
            leaf["source"] = f"{AI_SOURCE_PREFIX}source not given"
            self.note(where, f"{where} had an invalid source ({source[:40]!r}): replaced.")
        verified = leaf.get("verified")
        if verified is True:
            self.note(
                where, f"{where} claimed verified: true. An AI reply is never verified: reset."
            )
        if not (isinstance(verified, str) and DATE_RE.fullmatch(verified)):
            leaf["verified"] = self.today.isoformat()
            if verified is not True:
                self.entered.append(where)

    def summarise_entered(self) -> None:
        if self.entered:
            shown = ", ".join(self.entered[:4]) + (", ..." if len(self.entered) > 4 else "")
            self.note(
                "(all values)",
                f"{len(self.entered)} value(s) marked verified: false or without a date were "
                f"stored with today's date ({self.today.isoformat()}) as the date entered, "
                f"still labelled unverified: {shown}.",
            )

    # validator-driven
    def drop(self, loc: tuple[str | int, ...]) -> bool:
        parent = _at(self.data, loc[:-1])
        if isinstance(parent, dict) and loc[-1] in parent:
            del parent[loc[-1]]
            return True
        return False

    def leaf_prefix(self, loc: tuple[str | int, ...]) -> tuple[str | int, ...] | None:
        for i, part in enumerate(loc):
            if isinstance(part, str) and part in LEAF_FIELDS:
                return loc[: i + 1]
        return None

    def reset_block(self, block: str, message: str) -> bool:
        if block not in self.data or self.data[block] is None:
            return False
        us = self.data.get("us_resident", True) is not False and (
            str(self.data.get("country", "US")).upper() == "US"
        )
        if block in ("local_tax", "special_regime", "inheritance"):
            self.data[block] = None
            self.note(block, f"{block} could not be read ({message}): set to none.")
        elif block == "health" and not us:
            self.data["health"] = {
                "kind": "fixed_annual",
                "minimum_annual": null_leaf("yearly health cost per person"),
                "note": "unknown: add later",
            }
            self.note(block, f"health could not be read ({message}): set to unknown.")
        elif block in ("asset_taxes", "living_cost", "health"):
            del self.data[block]
            self.note(block, f"{block} could not be read ({message}): the defaults apply.")
        else:
            return False
        return True


def _at(data: Any, loc: tuple[str | int, ...]) -> Any:
    for part in loc:
        try:
            data = data[part]
        except (KeyError, IndexError, TypeError):
            return None
    return data


def _short(msg: str) -> str:
    msg = msg.removeprefix("Value error, ")
    return msg if len(msg) <= 80 else msg[:79] + "..."


def _fix_errors(fx: _Fixer, exc: ValidationError) -> list[Problem]:
    """Apply one round of repairs for `exc`; return the errors nothing could repair."""
    left: list[Problem] = []
    changed = False
    done: set[tuple[str | int, ...]] = set()
    for err in exc.errors():
        loc = tuple(err["loc"])
        msg = _short(err["msg"])
        if err["type"] == "extra_forbidden":
            if fx.drop(loc):
                fx.note(fmt_path(loc), f"{fmt_path(loc)} is not a field of the schema: dropped.")
                changed = True
            continue
        leaf = fx.leaf_prefix(loc)
        if leaf is not None:
            if leaf in done:
                continue
            done.add(leaf)
            parent = _at(fx.data, leaf[:-1])
            if isinstance(parent, dict):
                parent[leaf[-1]] = null_leaf(f"AI value rejected: {msg}")
                fx.note(
                    fmt_path(leaf),
                    f"{fmt_path(leaf)} was rejected ({msg}): replaced with unknown.",
                )
                changed = True
                continue
        if loc and isinstance(loc[0], str) and fx.reset_block(loc[0], msg):
            changed = True
            continue
        left.append(Problem(path=fmt_path(loc) or "(profile)", message=msg))
    return [] if changed else left


def _label(path: str) -> str:
    """A plain label for a leaf path."""
    table = [
        (r"^medicaid_expansion$", "Medicaid expansion status"),
        (r"^local_tax\.tables\[(\d+)\]\.schedule$", "Income tax rates (table {0})"),
        (
            r"^local_tax\.tables\[(\d+)\]\.joint_schedule$",
            "Income tax rates for couples (table {0})",
        ),
        (r"^local_tax\.surcharges\[(\d+)\]\.rate$", "Income tax surcharge rate ({0})"),
        (r"^local_tax\.flat_groups\.(\w+)\.rate$", "Flat tax rate ({0})"),
        (r"^local_tax\.income\.(\w+)\.", "Share of {0} taxed"),
        (r"^asset_taxes\.home_property_rate$", "Home property tax rate"),
        (r"^asset_taxes\.home_exemption_share$", "Homeowner exemption share"),
        (r"^asset_taxes\.home_exemption_cap$", "Homeowner exemption cap"),
        (r"^asset_taxes\.home_multiplier$", "Property tax multiplier"),
        (r"^asset_taxes\.financial_assets_rate$", "Tax on financial assets"),
        (r"^asset_taxes\.foreign_property_rate$", "Tax on a home abroad"),
        (r"^health\.minimum_annual$", "Yearly health cost per person"),
        (r"^health\.income_cap$", "Health contribution income cap"),
        (r"^health\.components\[(\d+)\]\.", "Health contribution rate ({0})"),
        (r"^special_regime\.rate$", "Special regime rate"),
        (r"^special_regime\.duration_years$", "Special regime duration"),
        (r"^inheritance\.bands$", "Inheritance tax bands"),
        (r"^inheritance\.exemptions\[(\d+)\]\.", "Inheritance allowance ({0})"),
    ]
    for pattern, text in table:
        m = re.search(pattern, path)
        if m:
            return text.format(*m.groups())
    return path.replace("_", " ").replace(".", " > ")


def unresolved_values(profile: LocationProfile) -> list[Unresolved]:
    out: list[Unresolved] = []
    for path, leaf in iter_leaves(profile):
        label = _label(path)
        if leaf.is_null:
            out.append(
                Unresolved(
                    path=path,
                    label=label,
                    affects=f"{label}: blocks only the runs that need it",
                    kind="unknown",
                )
            )
        elif leaf.estimate:
            out.append(
                Unresolved(
                    path=path,
                    label=label,
                    affects=f"{label}: an estimate; it runs, check and edit it",
                    kind="estimate",
                )
            )
        elif leaf.todo and TODO_MARKER in leaf.todo:
            out.append(
                Unresolved(
                    path=path,
                    label=label,
                    affects=f"{label}: set but flagged to verify",
                    kind="dispute",
                )
            )
    return out


def check_reply(text: str, taken_ids: set[str], today: date | None = None) -> CheckResult:
    """Extract, repair and validate a pasted reply. Never raises for bad text."""
    data, why = extract_json_object(text or "")
    if data is None:
        return CheckResult(
            ok=False,
            repairs=[],
            unresolved=[],
            errors=[Problem(path="(reply)", message=why or "No JSON object found")],
        )
    fx = _Fixer(data, taken_ids, today or date.today())
    fx.identity()
    fx.medicaid()
    fx.leaves(fx.data)
    fx.summarise_entered()
    errors: list[Problem] = []
    for _ in range(MAX_ITERATIONS):
        try:
            profile = LocationProfile.model_validate(fx.data)
        except ValidationError as exc:
            errors = _fix_errors(fx, exc)
            if errors:
                break
            continue
        return CheckResult(
            ok=True,
            profile=json.loads(profile.model_dump_json()),
            repairs=fx.repairs,
            unresolved=unresolved_values(profile),
            errors=[],
        )
    else:
        errors = [Problem(path="(profile)", message="Could not repair after many attempts.")]
    return CheckResult(ok=False, profile=fx.data, repairs=fx.repairs, unresolved=[], errors=errors)
