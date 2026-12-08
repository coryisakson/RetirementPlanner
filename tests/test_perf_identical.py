"""C4: the hot-path speedups change no result. Each is compared with the plain computation on
synthetic inputs: `grow` without re-validation, the heir-tax cache and the rule-block cache."""

from __future__ import annotations

import sys
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_api.projection import rules_dir, verified_rules
from planner_engine.accounts.growth import GrowthRecord, grow
from planner_engine.inheritance import schedule
from planner_engine.inheritance.models import Heir
from planner_engine.inheritance.schedule import HeirTax
from planner_engine.projection import Scenario
from planner_engine.projection.run import RuleBook
from planner_engine.rules import RulesBlockedError
from planner_engine.rules import requirements as req
from planner_engine.rules.models import TaxRules
from planner_engine.rules.requirements import FEATURE_PATHS, Feature, check_runnable, null_leaves
from planner_engine.tax.federal import compute_federal_tax

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import bench_engine

RULES = verified_rules(rules_dir())
RATES = [Decimal(r) for r in ("0.07", "-0.3", "0", "-1", "0.123456", "0.5")]


def _accounts() -> list[object]:
    out = []
    for name in ("bench", "sample", "mortgage"):
        data = bench_engine.variants()[name]
        out += [p.account for p in Scenario.model_validate(data).accounts]
    return out


def test_grow_matches_the_validated_construction() -> None:
    accounts = _accounts()
    kinds = {a.kind for a in accounts}  # type: ignore[attr-defined]
    assert {"cash", "taxable", "traditional_ira", "roth_ira", "employer_plan"} <= kinds
    for account in accounts:
        for rate in RATES:
            updated, record = grow(account, rate)  # type: ignore[arg-type]
            validated = GrowthRecord.model_validate(record.model_dump())
            assert record == validated
            assert record.model_dump_json() == validated.model_dump_json()
            assert updated.total >= 0  # type: ignore[attr-defined]


def test_grow_still_rejects_a_return_below_minus_100_percent() -> None:
    account = _accounts()[0]
    with pytest.raises(ValueError, match="below -100%"):
        grow(account, Decimal("-1.01"))  # type: ignore[arg-type]


# --- heir tax -------------------------------------------------------------------------------------


def _heir(income: str = "40000.00", status: str = "single") -> Heir:
    return Heir(
        id="kid",
        birth_date=date(1992, 3, 4),
        income=Decimal(income),
        filing_status=status,  # type: ignore[arg-type]
    )


def _heir_tax(heir: Heir) -> HeirTax:
    inflation = Decimal("0.025")
    return HeirTax(heir, RuleBook(RULES, inflation).for_year, inflation, 2026)


def test_heir_extra_cache_equals_the_direct_computation() -> None:
    schedule._EXTRA_CACHE.clear()
    amounts = [Decimal(a) for a in ("1000.00", "25000.00", "80000.00", "250000.00", "1000")]
    for heir in (_heir(), _heir("0.00", "mfj"), _heir("95000.00")):
        cold, hot = _heir_tax(heir), _heir_tax(heir)
        for year in (2027, 2033, 2041, 2060):
            for taxable in amounts:
                rules = cold.rules_for(year)
                direct = compute_federal_tax(cold._input(year, taxable), rules)
                base = compute_federal_tax(cold._input(year, Decimal(0)), rules)
                want = (direct.total_tax - base.total_tax, direct.marginal_ordinary_rate)
                got = [
                    cold.extra(year, taxable),
                    hot.extra(year, taxable),
                    cold.extra(year, taxable),
                ]
                assert got == [want, want, want]
                assert [str(v) for v in got[1]] == [str(v) for v in want]  # same exponents too


def test_heir_extra_cache_is_keyed_on_the_heir_and_the_amount() -> None:
    schedule._EXTRA_CACHE.clear()
    a, b = _heir_tax(_heir("10000.00")), _heir_tax(_heir("90000.00"))
    year, taxable = 2035, Decimal("30000.00")
    assert a.extra(year, taxable) != b.extra(year, taxable)
    assert a.extra(year, taxable) == a.extra(year, taxable)
    assert a.extra(year, Decimal("60000.00")) != a.extra(year, taxable)
    assert a.extra(year, Decimal(0)) == (Decimal(0), a.base(year).marginal_ordinary_rate)


def test_heir_extra_cache_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    schedule._EXTRA_CACHE.clear()
    monkeypatch.setattr(schedule, "_EXTRA_CACHE_MAX", 3)
    ht = _heir_tax(_heir())
    for n in range(1, 8):
        ht.extra(2030, Decimal(n * 1000))
    assert len(schedule._EXTRA_CACHE) <= 3


# --- rule-block cache -----------------------------------------------------------------------------


def _blocked_rules() -> TaxRules:
    """The first verified year with the NIIT rate null (a federal_income_tax run needs it)."""
    rules = RULES[0]
    niit = rules.federal.niit
    rate = niit.rate.model_copy(update={"value": None, "todo": "TODO(verify) test fixture"})
    out = rules.model_copy(
        update={
            "federal": rules.federal.model_copy(
                update={"niit": niit.model_copy(update={"rate": rate})}
            )
        }
    )
    assert [p for p, _ in null_leaves(out) if p.startswith("federal.niit")] == ["federal.niit.rate"]
    return out


def _expected_blocked(rules: TaxRules, features: list[Feature]) -> list[str]:
    paths: list[str] = []
    for feature in dict.fromkeys(features):
        for prefix in FEATURE_PATHS[feature]:
            for path, _ in null_leaves(rules):
                if req._under(path, prefix) and path not in paths:
                    paths.append(path)
    return paths


def test_blocked_features_raise_the_same_error_every_time() -> None:
    req._BLOCKED_CACHE.clear()
    rules = _blocked_rules()
    features = [Feature.FEDERAL_INCOME_TAX, Feature.NIIT]
    errors = []
    for _ in range(3):
        with pytest.raises(RulesBlockedError) as caught:
            check_runnable(rules, features)
        errors.append(caught.value)
    want = _expected_blocked(rules, features)
    assert want == ["federal.niit.rate"]
    for e in errors:
        assert [b.path for b in e.blocked] == want and e.tax_year == rules.tax_year
        assert str(e) == str(errors[0]) and e.blocked == errors[0].blocked
    assert errors[0] is not errors[1]  # a fresh error each time
    check_runnable(rules, [Feature.FEDERAL_INCOME_TAX])  # a feature that does not need the rate


def test_a_runnable_check_passes_every_time() -> None:
    req._BLOCKED_CACHE.clear()
    for _ in range(3):
        check_runnable(
            RULES[0], [Feature.FEDERAL_INCOME_TAX, Feature.NIIT, Feature.SENIOR_DEDUCTION]
        )


def test_the_cache_does_not_confuse_rule_sets_or_feature_lists() -> None:
    req._BLOCKED_CACHE.clear()
    blocked, fine = _blocked_rules(), RULES[0]
    check_runnable(fine, [Feature.NIIT])
    with pytest.raises(RulesBlockedError):
        check_runnable(blocked, [Feature.NIIT])
    check_runnable(fine, [Feature.NIIT])
    with pytest.raises(RulesBlockedError):
        check_runnable(blocked, [Feature.NIIT])


def test_rmd_cohorts_are_still_checked_per_birth_date() -> None:
    req._BLOCKED_CACHE.clear()
    rules = RULES[0]
    born_1959 = [date(1959, 6, 1)]  # the cohort whose applicable age is null in the 2026 rules
    for _ in range(2):
        with pytest.raises(RulesBlockedError, match="applicable_age"):
            check_runnable(rules, [Feature.RMD], born_1959)
    check_runnable(rules, [Feature.RMD], [date(1950, 6, 1)])
    check_runnable(rules, [Feature.RMD])  # no owners: only the table is needed
