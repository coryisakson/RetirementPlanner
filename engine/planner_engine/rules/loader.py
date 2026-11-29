"""Parse and validate `rules/<year>.yaml`.

`parse_rules` and `parse_rules_yaml` are pure. `load_rules_file` is the only function in the engine
that touches the filesystem: it reads a path chosen by the caller and hands the text to the parser.
"""

from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError

from planner_engine.rules.models import TaxRules


class RulesValidationError(ValueError):
    """The rule file is malformed: unknown keys, missing sources, bad dates or values."""


class _DecimalLoader(yaml.SafeLoader):
    """SafeLoader that reads YAML floats as `Decimal` (from their text) so no float enters."""


def _decimal(loader: yaml.SafeLoader, node: yaml.Node) -> Decimal:
    assert isinstance(node, yaml.ScalarNode)
    return Decimal(loader.construct_scalar(node).replace("_", ""))


_DecimalLoader.add_constructor("tag:yaml.org,2002:float", _decimal)


def _format_errors(source: str, err: ValidationError) -> str:
    lines = []
    for e in err.errors():
        loc = ".".join(str(p) for p in e["loc"] if p not in ("function-after",))
        lines.append(f"  - {loc or '<root>'}: {e['msg']}")
    return f"{source}: {err.error_count()} problem(s) in tax rules:\n" + "\n".join(lines)


def parse_rules(data: Mapping[str, Any], source: str = "<rules>") -> TaxRules:
    """Validate already-parsed rule data."""
    try:
        return TaxRules.model_validate(data)
    except ValidationError as err:
        raise RulesValidationError(_format_errors(source, err)) from None


def parse_rules_yaml(text: str, source: str = "<rules>") -> TaxRules:
    try:
        data = yaml.load(text, Loader=_DecimalLoader)  # SafeLoader subclass: no object tags
    except yaml.YAMLError as err:
        raise RulesValidationError(f"{source}: not valid YAML: {err}") from None
    if not isinstance(data, dict):
        raise RulesValidationError(f"{source}: top level must be a mapping")
    return parse_rules(data, source)


def load_rules_file(path: Path) -> TaxRules:
    """Read and validate one `<year>.yaml`; the file name must match its `tax_year`."""
    rules = parse_rules_yaml(path.read_text(encoding="utf-8"), str(path))
    if path.stem.isdigit() and int(path.stem) != rules.tax_year:
        raise RulesValidationError(f"{path}: tax_year {rules.tax_year} does not match file name")
    return rules
