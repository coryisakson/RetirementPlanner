"""The parameters chat may set, with friendly names, units and value parsing.

`set_parameter` takes only paths listed here. Each entry is checked against the engine's `Scenario`
model at import (a renamed or removed field breaks loudly, not silently), and every write is
validated again with `Scenario.model_validate`. Widen the list field by field.

Friendly names follow the wording of the input forms (`web/src/ScenarioForm.tsx`) and
`web/src/labels.ts`, which the image does not ship, so the account-kind names are mirrored below
and a test compares them with `labels.ts` in a checkout.
"""

from __future__ import annotations

import re
import types
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, Union, get_args, get_origin

from pydantic import BaseModel

from planner_engine.projection import Scenario

# Mirror of `KIND_LABELS` in web/src/labels.ts.
KIND_LABELS: dict[str, str] = {
    "cash": "Cash",
    "taxable": "Brokerage (taxable)",
    "traditional_ira": "Traditional IRA",
    "roth_ira": "Roth IRA",
    "employer_plan": "401(k) / 403(b) / 457(b)",
    "hsa": "HSA",
    "alternative": "Alternative holdings",
}

Kind = Literal["money", "rate", "int", "date", "bool"]


@dataclass(frozen=True)
class Param:
    """One settable field. `path` may name a person as `{who}` (taxpayer or spouse)."""

    path: str
    label: str  # "{name}" is the person's first name, when the path has {who}
    kind: Kind
    unit: str = ""  # appended in read-backs: "per year", "per month", "years"
    nullable: bool = False  # a blank or "none" value clears the field (stored as null)


PARAMS: tuple[Param, ...] = (
    Param("spending.annual", "Yearly spending (today's $)", "money", "per year"),
    Param(
        "spending.medical_annual",
        "Household out-of-pocket medical per year (today's $)",
        "money",
        "per year",
    ),
    Param("assumptions.inflation", "Inflation rate", "rate"),
    Param(
        "assumptions.health_inflation",
        "Health cost inflation rate",
        "rate",
        nullable=True,
    ),
    Param("assumptions.returns.stocks", "Stocks yearly return", "rate"),
    Param("assumptions.returns.bonds", "Bonds yearly return", "rate"),
    Param("assumptions.returns.cash", "Cash yearly return", "rate"),
    Param("assumptions.returns.real_estate", "Real estate yearly return", "rate"),
    Param("end_year", "Last year of the projection", "int"),
    Param("{who}.retirement_date", "{name}'s retirement date", "date"),
    Param("{who}.wages", "{name}'s yearly wages (today's $)", "money", "per year"),
    Param("{who}.life_expectancy", "{name}'s life expectancy", "int", "years"),
    Param(
        "{who}.social_security.claim_age_years",
        "{name}'s Social Security claim age",
        "int",
        "years",
    ),
    Param(
        "{who}.social_security.claim_age_months",
        "{name}'s Social Security claim age, extra months",
        "int",
        "months",
    ),
    Param(
        "{who}.social_security.pia_monthly",
        "{name}'s Social Security benefit at full retirement age",
        "money",
        "per month",
    ),
)

PEOPLE = ("taxpayer", "spouse")


def _expand() -> dict[str, Param]:
    out: dict[str, Param] = {}
    for p in PARAMS:
        if "{who}" in p.path:
            for who in PEOPLE:
                out[p.path.replace("{who}", who)] = p
        else:
            out[p.path] = p
    return out


ALLOWED: dict[str, Param] = _expand()


def _unwrap(annotation: Any) -> Any:
    """`X | None` and `Annotated[X, ...]` to X."""
    while True:
        origin = get_origin(annotation)
        if origin is Union or origin is types.UnionType:
            args = [a for a in get_args(annotation) if a is not type(None)]
            if len(args) != 1:
                return annotation
            annotation = args[0]
        elif hasattr(annotation, "__metadata__"):
            annotation = get_args(annotation)[0]
        else:
            return annotation


def resolves(path: str) -> bool:
    """True when `path` names a field of the `Scenario` model (dict values by key)."""
    node: Any = Scenario
    for part in path.split("."):
        node = _unwrap(node)
        if isinstance(node, type) and issubclass(node, BaseModel):
            field = node.model_fields.get(part)
            if field is None:
                return False
            node = field.annotation
        elif get_origin(node) is dict:
            node = get_args(node)[1]
        else:
            return False
    return True


for _path in ALLOWED:
    if not resolves(_path):
        raise RuntimeError(f"assistant allowlist: {_path} is not a Scenario field")


def label_for(path: str, scenario: dict[str, Any]) -> str:
    param = ALLOWED[path]
    who = path.split(".")[0]
    person = scenario.get(who) or {}
    name = (person.get("name") or "").strip() or ("Taxpayer" if who == "taxpayer" else "Spouse")
    return param.label.replace("{name}", name)


# --- value parsing and display ------------------------------------------------------------------


class BadValue(ValueError):
    """The value could not be read as the field's kind."""


def parse_money(value: Any) -> Decimal:
    if isinstance(value, bool):
        raise BadValue("a dollar amount is needed")
    try:
        d = Decimal(re.sub(r"[$,\s]", "", str(value)))
    except InvalidOperation:
        raise BadValue(f"{value!r} is not a dollar amount") from None
    if not d.is_finite():
        raise BadValue(f"{value!r} is not a dollar amount")
    return d.quantize(Decimal("0.01"))


def parse_rate(value: Any) -> Decimal:
    """A rate in percent: 5, "5" and "5%" all mean 5%, stored as the fraction 0.05."""
    if isinstance(value, bool):
        raise BadValue("a percentage is needed")
    try:
        d = Decimal(str(value).strip().removesuffix("%").strip())
    except InvalidOperation:
        raise BadValue(f"{value!r} is not a percentage") from None
    if not d.is_finite():
        raise BadValue(f"{value!r} is not a percentage")
    return (d / 100).normalize() if d != 0 else Decimal(0)


def parse_int(value: Any) -> int:
    if isinstance(value, bool):
        raise BadValue("a whole number is needed")
    try:
        d = Decimal(str(value).strip())
    except InvalidOperation:
        raise BadValue(f"{value!r} is not a whole number") from None
    if d != d.to_integral_value():
        raise BadValue(f"{value!r} is not a whole number")
    return int(d)


_RELATIVE = re.compile(r"^([+-])\s*(\d+)\s*(day|week|month|year)s?$", re.IGNORECASE)


def add_months(d: date, months: int) -> date:
    index = d.year * 12 + (d.month - 1) + months
    year, month = divmod(index, 12)
    month += 1
    for day in (d.day, 30, 29, 28):
        try:
            return date(year, month, day)
        except ValueError:
            continue
    raise BadValue("date out of range")


def parse_date(value: Any, current: str | None) -> date:
    """An ISO date, or a shift of the current one: "+6 months", "-1 year", "+10 days"."""
    text = str(value).strip()
    m = _RELATIVE.match(text)
    if m:
        if not current:
            raise BadValue("there is no current date to shift; give a date like 2031-01-01")
        base = date.fromisoformat(current)
        n = int(m[2]) * (1 if m[1] == "+" else -1)
        unit = m[3].lower()
        if unit == "day":
            return base + timedelta(days=n)
        if unit == "week":
            return base + timedelta(weeks=n)
        return add_months(base, n * (12 if unit == "year" else 1))
    try:
        return date.fromisoformat(text)
    except ValueError:
        raise BadValue(f"{value!r} is not a date; use YYYY-MM-DD or +6 months") from None


def parse_value(param: Param, value: Any, current: Any) -> Any:
    """The JSON form of `value` for the scenario (money and rates as decimal strings)."""
    if param.nullable and (
        value is None
        or str(value).strip().lower() in ("", "none", "null", "same", "same as inflation")
    ):
        return None
    if param.kind == "money":
        return str(parse_money(value))
    if param.kind == "rate":
        return format(parse_rate(value), "f")
    if param.kind == "int":
        return parse_int(value)
    if param.kind == "date":
        return parse_date(value, current if isinstance(current, str) else None).isoformat()
    if isinstance(value, bool):
        return value
    raise BadValue("true or false is needed")


def show(kind: Kind | str, value: Any, unit: str = "") -> str:
    """A value as the read-back says it: $40,000, 5%, 2031-01-01."""
    if value is None:
        return "not set"
    suffix = f" {unit}" if unit else ""
    if kind == "money":
        amount = Decimal(str(value))
        sign = "-" if amount < 0 else ""
        whole = abs(amount)
        text = f"{whole:,.0f}" if whole == whole.to_integral_value() else f"{whole:,.2f}"
        return f"{sign}${text}{suffix}"
    if kind == "rate":
        pct = (Decimal(str(value)) * 100).normalize()
        return f"{format(pct, 'f')}%"
    return f"{value}{suffix}"
