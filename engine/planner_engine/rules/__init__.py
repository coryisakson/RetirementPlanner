"""Tax-rule tables as data: schema, validation, run requirements and future-year projection."""

from planner_engine.rules.loader import (
    RulesValidationError,
    load_rules_file,
    parse_rules,
    parse_rules_yaml,
)
from planner_engine.rules.models import FilingStatus, Leaf, TaxRules
from planner_engine.rules.projection import project_rules
from planner_engine.rules.requirements import (
    Feature,
    RulesBlockedError,
    check_runnable,
    iter_leaves,
    null_leaves,
    rmd_applicable_age,
)

__all__ = [
    "Feature",
    "FilingStatus",
    "Leaf",
    "RulesBlockedError",
    "RulesValidationError",
    "TaxRules",
    "check_runnable",
    "iter_leaves",
    "load_rules_file",
    "null_leaves",
    "parse_rules",
    "parse_rules_yaml",
    "project_rules",
    "rmd_applicable_age",
]
