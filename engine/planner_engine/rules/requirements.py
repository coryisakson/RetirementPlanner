"""Which rule values a run needs, and blocking runs whose needed values are still null.

A `null` leaf only blocks the runs that use it: a plan with nobody on Medicare is not blocked by a
missing IRMAA tier, and an RMD age that is null for one birth cohort only blocks owners born in it.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Any

from pydantic import BaseModel

from planner_engine.rules.models import Leaf, RmdCohort, TaxRules


class Feature(StrEnum):
    """Parts of the engine that read rule tables."""

    FEDERAL_INCOME_TAX = "federal_income_tax"
    SENIOR_DEDUCTION = "senior_deduction"
    NIIT = "niit"
    COLLECTIBLES = "collectibles"
    SS_TAXABILITY = "ss_taxability"
    FEIE = "feie"
    MEDICAID = "medicaid"
    ACA = "aca"
    IRMAA = "irmaa"
    RMD = "rmd"
    CONTRIBUTION_LIMITS = "contribution_limits"
    SOCIAL_SECURITY_BENEFITS = "social_security_benefits"
    SS_CLAIMING = "ss_claiming"
    EARLY_DISTRIBUTIONS = "early_distributions"
    QCD = "qcd"
    SEPP = "sepp"
    ESTATE_TAX = "estate_tax"
    INHERITED_RMD = "inherited_rmd"
    SS_SURVIVOR = "ss_survivor"
    SURVIVOR_FILING = "survivor_filing_status"
    PROPERTY_SALE = "property_sale"
    RENTAL = "rental"


# Each feature needs every leaf at or under these dotted paths.
FEATURE_PATHS: Mapping[Feature, tuple[str, ...]] = {
    Feature.FEDERAL_INCOME_TAX: (
        "federal.ordinary_brackets",
        "federal.tax_table",
        "federal.capital_loss_limit",
        "federal.standard_deduction",
        "federal.ltcg_qd_brackets",
    ),
    Feature.SENIOR_DEDUCTION: ("federal.senior_deduction",),
    Feature.PROPERTY_SALE: ("federal.home_sale_exclusion",),
    Feature.RENTAL: ("federal.passive_loss", "federal.rental_recovery_years"),
    Feature.NIIT: ("federal.niit",),
    Feature.COLLECTIBLES: ("federal.collectibles_max_rate",),
    Feature.SS_TAXABILITY: ("federal.ss_taxability",),
    # Location housing limits are checked for the location actually used (Form 2555 line 29b).
    Feature.FEIE: (
        "federal.feie.max_exclusion",
        "federal.feie.housing_base_pct_of_exclusion",
        "federal.feie.housing_max_pct_of_exclusion",
        "federal.feie.physical_presence_min_full_days",
    ),
    Feature.MEDICAID: ("poverty_guidelines", "medicaid"),
    Feature.ACA: ("aca",),
    Feature.IRMAA: ("irmaa",),
    # Cohort ages are checked per owner birth date, see `check_runnable(birth_dates=...)`.
    Feature.RMD: ("rmd.uniform_lifetime_table",),
    Feature.CONTRIBUTION_LIMITS: ("contributions",),
    Feature.SOCIAL_SECURITY_BENEFITS: ("social_security",),
    Feature.SS_CLAIMING: ("social_security.claiming", "social_security.cola"),
    Feature.EARLY_DISTRIBUTIONS: ("distributions.early", "distributions.roth"),
    Feature.QCD: ("distributions.qcd",),
    # The mortality rates are checked only when the fixed annuitization method is used.
    Feature.SEPP: (
        "distributions.sepp.interest_rate_floor",
        "distributions.sepp.federal_midterm_multiplier",
        "distributions.sepp.minimum_years",
        "distributions.sepp.uniform_lifetime_table",
        "distributions.sepp.single_life_table",
    ),
    Feature.ESTATE_TAX: ("federal.estate_tax",),
    Feature.INHERITED_RMD: ("rmd.beneficiaries", "distributions.sepp.single_life_table"),
    Feature.SS_SURVIVOR: ("social_security.survivor",),
    Feature.SURVIVOR_FILING: ("federal.qualifying_surviving_spouse_years",),
}


@dataclass(frozen=True)
class BlockedValue:
    path: str
    todo: str
    needed_by: str


class RulesBlockedError(Exception):
    """A requested run needs rule values that are still null (unverified)."""

    def __init__(self, tax_year: int, blocked: list[BlockedValue]) -> None:
        self.tax_year = tax_year
        self.blocked = blocked
        lines = [f"  - {b.path} (needed by {b.needed_by}): {b.todo}" for b in blocked]
        super().__init__(
            f"Run blocked: tax rules for {tax_year} have {len(blocked)} unverified value(s) "
            "this run needs. Verify them in rules/<year>.yaml or override them in a law "
            "scenario:\n" + "\n".join(lines)
        )

    def __reduce__(self) -> tuple[type[RulesBlockedError], tuple[int, list[BlockedValue]]]:
        # Pickle by the constructor's arguments: the default rebuilds from `args` (the message)
        # and fails, which a process pool reports as a broken pool instead of this error.
        return (type(self), (self.tax_year, self.blocked))


def iter_leaves(node: Any, prefix: str = "") -> Iterator[tuple[str, Leaf[Any]]]:
    """Yield `(dotted_path, leaf)` for every leaf under `node`."""
    if isinstance(node, Leaf):
        yield prefix, node
    elif isinstance(node, BaseModel):
        for name in type(node).model_fields:
            yield from iter_leaves(getattr(node, name), f"{prefix}.{name}" if prefix else name)
    elif isinstance(node, (list, tuple)):
        for i, item in enumerate(node):
            yield from iter_leaves(item, f"{prefix}[{i}]")
    elif isinstance(node, dict):  # location profiles: income treatments, flat groups
        for key, item in node.items():
            yield from iter_leaves(item, f"{prefix}.{key}" if prefix else str(key))


def null_leaves(rules: TaxRules) -> list[tuple[str, Leaf[Any]]]:
    return [(path, leaf) for path, leaf in iter_leaves(rules) if leaf.is_null]


# Null leaves per rule set, by object identity (the object is kept so its id is not reused).
# Rule sets are immutable, and only null leaves can block, so a check scans just those: the
# same result as walking the whole tree, without re-walking it for every year of every run.
_NULL_CACHE: dict[int, tuple[TaxRules, list[tuple[str, Leaf[Any]]]]] = {}
_NULL_CACHE_MAX = 4096


def _null_leaves_cached(rules: TaxRules) -> list[tuple[str, Leaf[Any]]]:
    hit = _NULL_CACHE.get(id(rules))
    if hit is not None and hit[0] is rules:
        return hit[1]
    leaves = null_leaves(rules)
    if len(_NULL_CACHE) >= _NULL_CACHE_MAX:
        _NULL_CACHE.clear()
    _NULL_CACHE[id(rules)] = (rules, leaves)
    return leaves


# Blocked values per (rule set, features) when no RMD cohort is involved; same identity guard.
_BLOCKED_CACHE: dict[
    tuple[int, tuple[Feature, ...]], tuple[TaxRules, tuple[BlockedValue, ...]]
] = {}


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith((prefix + ".", prefix + "["))


def _cohort_for(rules: TaxRules, birth_date: date) -> tuple[int, RmdCohort]:
    for i, cohort in enumerate(rules.rmd.applicable_age_by_birth_date):
        if (cohort.born_from is None or birth_date >= cohort.born_from) and (
            cohort.born_before is None or birth_date < cohort.born_before
        ):
            return i, cohort
    raise ValueError(f"rules {rules.tax_year}: no RMD cohort covers birth date {birth_date}")


def check_runnable(
    rules: TaxRules, features: Iterable[Feature], birth_dates: Iterable[date] = ()
) -> None:
    """Raise `RulesBlockedError` listing every null value the requested features need.

    `birth_dates` are the account owners' birth dates; with `Feature.RMD` their cohorts'
    applicable ages are required too.
    """
    wanted = list(dict.fromkeys(features))
    leaves = _null_leaves_cached(rules)
    blocked: list[BlockedValue] = []
    seen: set[str] = set()

    def add(path: str, leaf: Leaf[Any], needed_by: str) -> None:
        if leaf.is_null and path not in seen:
            seen.add(path)
            blocked.append(BlockedValue(path, leaf.todo or "", needed_by))

    def scan() -> None:
        for feature in wanted:
            for prefix in FEATURE_PATHS[feature]:
                for path, leaf in leaves:
                    if _under(path, prefix):
                        add(path, leaf, feature.value)

    if not (Feature.RMD in wanted and birth_dates):
        # The answer depends only on the (immutable) rule set and the features: reuse it. The
        # blocked values are re-raised as a fresh error each time, with the same message.
        key = (id(rules), tuple(wanted))
        hit = _BLOCKED_CACHE.get(key)
        if hit is None or hit[0] is not rules:
            scan()
            if len(_BLOCKED_CACHE) >= _NULL_CACHE_MAX:
                _BLOCKED_CACHE.clear()
            hit = _BLOCKED_CACHE[key] = (rules, tuple(blocked))
        if hit[1]:
            raise RulesBlockedError(rules.tax_year, list(hit[1]))
        return
    scan()
    if Feature.RMD in wanted:
        for born in birth_dates:
            i, cohort = _cohort_for(rules, born)
            path = f"rmd.applicable_age_by_birth_date[{i}].applicable_age"
            add(path, cohort.applicable_age, f"{Feature.RMD.value} (owner born {born})")
    if blocked:
        raise RulesBlockedError(rules.tax_year, blocked)


def rmd_applicable_age(rules: TaxRules, birth_date: date) -> Decimal:
    """Applicable RMD age for an owner born on `birth_date`; blocks if that cohort is null."""
    i, cohort = _cohort_for(rules, birth_date)
    if cohort.applicable_age.value is None:
        path = f"rmd.applicable_age_by_birth_date[{i}].applicable_age"
        todo = cohort.applicable_age.todo or ""
        raise RulesBlockedError(rules.tax_year, [BlockedValue(path, todo, Feature.RMD.value)])
    return cohort.applicable_age.value
