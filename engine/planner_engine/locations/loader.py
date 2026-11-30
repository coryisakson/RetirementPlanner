"""Parse and validate seed location profiles (`rules/locations/*.yaml`).

`parse_location_yaml` is pure; `load_location_dir` reads the files of a directory the caller
chooses (like `load_rules_file`). YAML floats are read as `Decimal`, so no float enters.
"""

from __future__ import annotations

from pathlib import Path

import yaml
from pydantic import ValidationError

from planner_engine.locations.models import LocationProfile
from planner_engine.rules.loader import _DecimalLoader, _format_errors


class LocationValidationError(ValueError):
    """A location profile file is malformed."""


def parse_location_yaml(text: str, source: str = "<location>") -> LocationProfile:
    try:
        data = yaml.load(text, Loader=_DecimalLoader)  # SafeLoader subclass: no object tags
    except yaml.YAMLError as err:
        raise LocationValidationError(f"{source}: not valid YAML: {err}") from None
    if not isinstance(data, dict):
        raise LocationValidationError(f"{source}: top level must be a mapping")
    try:
        return LocationProfile.model_validate(data)
    except ValidationError as err:
        raise LocationValidationError(
            _format_errors(source, err).replace("tax rules", "location profile")
        ) from None


def load_location_dir(directory: Path) -> tuple[LocationProfile, ...]:
    """Every `*.yaml` profile in `directory`, sorted by file name."""
    out = [
        parse_location_yaml(f.read_text(encoding="utf-8"), str(f))
        for f in sorted(directory.glob("*.yaml"))
    ]
    ids = [p.id for p in out]
    if len(set(ids)) != len(ids):
        raise LocationValidationError(f"{directory}: duplicate location profile ids")
    return tuple(out)


__all__ = ["LocationValidationError", "load_location_dir", "parse_location_yaml"]
