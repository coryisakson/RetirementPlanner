"""Rules schema, loader, run requirements and projection (no tax computation here)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_engine.rules import (
    Feature,
    FilingStatus,
    RulesBlockedError,
    RulesValidationError,
    TaxRules,
    check_runnable,
    iter_leaves,
    load_rules_file,
    null_leaves,
    parse_rules,
    parse_rules_yaml,
    project_rules,
    rmd_applicable_age,
)
from shared import with_null

RULES_DIR = Path(__file__).resolve().parents[1] / "rules"
RULES_2026 = RULES_DIR / "2026.yaml"


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(RULES_2026)


# --- the real file -------------------------------------------------------------------------------


def test_real_file_validates(rules: TaxRules) -> None:
    assert rules.tax_year == 2026
    assert rules.status == "verified"
    mfj = rules.federal.ordinary_brackets.value
    assert mfj is not None
    assert [b.over for b in mfj.get(FilingStatus.MFJ)][:2] == [0, 24800]
    assert rules.federal.standard_deduction.base.value is not None
    assert rules.federal.standard_deduction.base.value.mfj == Decimal(32200)


def test_real_file_has_no_floats(rules: TaxRules) -> None:
    for _, leaf in iter_leaves(rules):
        assert not isinstance(leaf.value, float)
    rate = rules.aca.required_contribution_pct.value
    assert isinstance(rate, Decimal) and rate == Decimal("0.0996")


def test_every_non_null_leaf_is_sourced(rules: TaxRules) -> None:
    for path, leaf in iter_leaves(rules):
        if leaf.value is not None:
            assert leaf.source and leaf.source.startswith("https://"), path
            assert leaf.verified is not None, path


def test_only_expected_values_are_null(rules: TaxRules) -> None:
    # Step 5 adds the 72(t) fixed annuitization mortality table, not yet read verbatim. (The
    # 2026 SALT limit, null since step 9b, was verified from IRC 164(b)(7)(A)(ii) on 2026-12-05.)
    assert [p for p, _ in null_leaves(rules)] == [
        "rmd.applicable_age_by_birth_date[3].applicable_age",
        "distributions.sepp.mortality_rates",
    ]


def test_every_rule_file_validates() -> None:
    files = sorted(RULES_DIR.glob("[0-9][0-9][0-9][0-9].yaml"))
    assert files
    for f in files:
        load_rules_file(f)


# --- rejection -----------------------------------------------------------------------------------


def test_rejects_missing_source(raw: dict[str, Any]) -> None:
    del raw["federal"]["niit"]["rate"]["source"]
    with pytest.raises(RulesValidationError, match=r"federal\.niit\.rate.*'source'"):
        parse_rules(raw)


def test_rejects_non_url_source(raw: dict[str, Any]) -> None:
    raw["federal"]["niit"]["rate"]["source"] = "IRS website"
    with pytest.raises(RulesValidationError, match="https:// URL"):
        parse_rules(raw)


def test_rejects_bad_verified_date(raw: dict[str, Any]) -> None:
    raw["contributions"]["ira"]["verified"] = "2026-13-45"
    with pytest.raises(RulesValidationError, match=r"contributions\.ira\.verified"):
        parse_rules(raw)


def test_rejects_missing_verified_date(raw: dict[str, Any]) -> None:
    del raw["contributions"]["ira"]["verified"]
    with pytest.raises(RulesValidationError, match="'verified'"):
        parse_rules(raw)


def test_rejects_unknown_key(raw: dict[str, Any]) -> None:
    raw["federal"]["niit"]["surtax"] = {"value": 1}
    with pytest.raises(RulesValidationError, match=r"federal\.niit\.surtax.*[Ee]xtra"):
        parse_rules(raw)


def test_rejects_unknown_key_inside_leaf(raw: dict[str, Any]) -> None:
    raw["contributions"]["ira"]["valeu"] = 7500
    with pytest.raises(RulesValidationError, match=r"contributions\.ira\.valeu"):
        parse_rules(raw)


def test_rejects_null_without_todo(raw: dict[str, Any]) -> None:
    raw["contributions"]["ira"] = {"value": None}
    with pytest.raises(RulesValidationError, match=r"TODO\(verify\)"):
        parse_rules(raw)


@pytest.mark.parametrize(
    ("section", "value", "message"),
    [
        (("contributions", "ira"), Decimal("-1"), "negative"),
        (("contributions", "ira"), Decimal("7500.001"), "two decimal places"),
        (("contributions", "ira"), "lots", "decimal"),
        (("federal", "niit", "rate"), Decimal("3.8"), "between 0 and 1"),
    ],
)
def test_rejects_malformed_values(
    raw: dict[str, Any], section: tuple[str, ...], value: Any, message: str
) -> None:
    node = raw
    for key in section:
        node = node[key]
    node["value"] = value
    with pytest.raises(RulesValidationError, match=message):
        parse_rules(raw)


def test_rejects_unsorted_brackets(raw: dict[str, Any]) -> None:
    single = raw["federal"]["ordinary_brackets"]["value"]["single"]
    single[1], single[2] = single[2], single[1]
    with pytest.raises(RulesValidationError, match="ascending"):
        parse_rules(raw)


def test_rejects_invalid_yaml() -> None:
    with pytest.raises(RulesValidationError, match="not valid YAML"):
        parse_rules_yaml("federal: [unclosed")


def test_rejects_file_name_year_mismatch(tmp_path: Path) -> None:
    wrong = tmp_path / "2027.yaml"
    wrong.write_text(RULES_2026.read_text())
    with pytest.raises(RulesValidationError, match="does not match file name"):
        load_rules_file(wrong)


# --- nulls block only the runs that need them ----------------------------------------------------


def test_null_blocks_run_that_needs_it(raw: dict[str, Any]) -> None:
    rules = with_null(raw, "irmaa", "tiers")
    with pytest.raises(RulesBlockedError) as exc:
        check_runnable(rules, [Feature.FEDERAL_INCOME_TAX, Feature.IRMAA])
    assert [b.path for b in exc.value.blocked] == ["irmaa.tiers"]
    assert "irmaa.tiers (needed by irmaa): TODO(verify) test placeholder" in str(exc.value)
    assert "Run blocked: tax rules for 2026" in str(exc.value)


def test_null_does_not_block_other_runs(raw: dict[str, Any]) -> None:
    rules = with_null(raw, "irmaa", "tiers")
    check_runnable(rules, [Feature.FEDERAL_INCOME_TAX, Feature.ACA, Feature.NIIT])


def test_all_features_run_on_real_file_without_rmd_1959(rules: TaxRules) -> None:
    check_runnable(rules, list(Feature), birth_dates=[date(1958, 6, 1), date(1962, 3, 4)])


def test_null_rmd_cohort_blocks_only_owners_born_in_it(rules: TaxRules) -> None:
    with pytest.raises(RulesBlockedError, match=r"owner born 1959-05-05"):
        check_runnable(rules, [Feature.RMD], birth_dates=[date(1959, 5, 5)])
    with pytest.raises(RulesBlockedError):
        rmd_applicable_age(rules, date(1959, 5, 5))
    # The same birth date does not block runs that never touch RMDs.
    check_runnable(rules, [Feature.FEDERAL_INCOME_TAX], birth_dates=[date(1959, 5, 5)])


@pytest.mark.parametrize(
    ("born", "age"),
    [
        (date(1949, 6, 30), Decimal("70.5")),
        (date(1949, 7, 1), Decimal(72)),
        (date(1950, 12, 31), Decimal(72)),
        (date(1951, 1, 1), Decimal(73)),
        (date(1958, 12, 31), Decimal(73)),
        (date(1960, 1, 1), Decimal(75)),
    ],
)
def test_rmd_applicable_age_cohorts(rules: TaxRules, born: date, age: Decimal) -> None:
    assert rmd_applicable_age(rules, born) == age


def test_blocked_error_lists_every_needed_null(raw: dict[str, Any]) -> None:
    with_null(raw, "federal", "niit", "rate")
    rules = with_null(raw, "federal", "senior_deduction", "phaseout_rate")
    with pytest.raises(RulesBlockedError) as exc:
        check_runnable(rules, [Feature.NIIT, Feature.SENIOR_DEDUCTION, Feature.FEIE])
    assert [b.path for b in exc.value.blocked] == [
        "federal.niit.rate",
        "federal.senior_deduction.phaseout_rate",
    ]


# --- projection ----------------------------------------------------------------------------------


def test_projection_marks_every_value_projected(rules: TaxRules) -> None:
    projected = project_rules(rules, 2028, Decimal("0.03"))
    assert projected.tax_year == 2028
    assert projected.status == "projected"
    assert projected.projected_from == 2026
    assert all(leaf.projected_from == 2026 for _, leaf in iter_leaves(projected))
    # The source year is untouched.
    assert rules.status == "verified"
    assert all(leaf.projected_from is None for _, leaf in iter_leaves(rules))


def test_projection_scales_indexed_money_only(rules: TaxRules) -> None:
    p = project_rules(rules, 2028, Decimal("0.03"))  # factor 1.0609
    base = p.federal.standard_deduction.base.value
    assert base is not None and base.mfj == Decimal(34161)  # 32,200 x 1.0609 = 34,160.98
    brackets = p.federal.ordinary_brackets.value
    assert brackets is not None
    assert brackets.mfj[1].over == Decimal(26310)  # 24,800 x 1.0609 = 26,310.32
    assert brackets.mfj[1].rate == Decimal("0.12")  # rates unchanged
    premium = p.irmaa.part_b_standard_premium_monthly.value
    assert premium == Decimal("215.26")  # 202.90 x 1.0609 = 215.256..., keeps cents
    # Statutory, rate and age values are carried unchanged.
    assert p.federal.niit.threshold.value == rules.federal.niit.threshold.value
    assert p.federal.senior_deduction.amount_per_eligible_person.value == Decimal(6000)
    assert p.aca.applicable_percentage.value == rules.aca.applicable_percentage.value
    assert p.rmd.uniform_lifetime_table.value == rules.rmd.uniform_lifetime_table.value
    assert p.poverty_guidelines.guideline_year == 2028


def test_projection_scales_feie_housing_limits(rules: TaxRules) -> None:
    p = project_rules(rules, 2028, Decimal("0.03"))  # factor 1.0609
    _, stuttgart = p.federal.feie.housing_limits.find("DE-stuttgart")
    assert stuttgart.annual.value == Decimal(48907)  # 46,100 x 1.0609 = 48,907.49
    assert stuttgart.daily.value == Decimal("133.99")  # 126.30 x 1.0609 = 133.99...
    assert stuttgart.locations == ["Boeblingen", "Ludwigsburg", "Nellingen", "Stuttgart"]
    assert p.federal.feie.physical_presence_min_full_days.value == 330  # statutory


def test_projection_keeps_nulls_and_their_blocking(rules: TaxRules) -> None:
    p = project_rules(rules, 2030, Decimal("0.025"))
    assert [path for path, _ in null_leaves(p)] == [
        "rmd.applicable_age_by_birth_date[3].applicable_age",
        "distributions.sepp.mortality_rates",
    ]
    with pytest.raises(RulesBlockedError, match="tax rules for 2030"):
        rmd_applicable_age(p, date(1959, 1, 1))


def test_projection_scales_qcd_limit_not_statutory_ages(rules: TaxRules) -> None:
    p = project_rules(rules, 2027, Decimal("0.02"))
    assert p.distributions.qcd.annual_limit.value == Decimal(113220)  # 111,000 x 1.02
    assert p.distributions.early.penalty_free_age.value == Decimal("59.5")
    assert p.distributions.early.additional_tax_rate.value == Decimal("0.10")
    assert p.distributions.sepp.federal_midterm_multiplier.value == Decimal("1.20")


def test_projection_result_still_validates(rules: TaxRules) -> None:
    p = project_rules(rules, 2027, Decimal("0.02"))
    assert TaxRules.model_validate(p.model_dump()) == p


@pytest.mark.parametrize(
    ("year", "inflation"), [(2026, Decimal("0.02")), (2025, Decimal("0.02")), (2027, Decimal(2))]
)
def test_projection_rejects_bad_arguments(rules: TaxRules, year: int, inflation: Decimal) -> None:
    with pytest.raises(ValueError):
        project_rules(rules, year, inflation)


def test_projection_requires_verified_base(rules: TaxRules) -> None:
    with pytest.raises(ValueError, match="verified"):
        project_rules(project_rules(rules, 2027, Decimal("0.02")), 2028, Decimal("0.02"))


# --- post-expiration ACA law (the enhanced 2021-2025 credit is gone) ----------------------------
# A rules edit that brings ARP-era law back must fail here, not pass silently.


def test_2026_aca_rules_have_no_enhanced_subsidy_bands(rules: TaxRules) -> None:
    aca = rules.aca
    bands = aca.applicable_percentage.value
    assert max(b.fpl_to for b in bands) == Decimal("4.00")
    assert bands[-1].to_inclusive is True
    assert aca.upper_limit_fpl.value == Decimal("4.00")
    assert aca.subsidy_cliff.value is True
    assert aca.excess_aptc_repayment_capped.value is False


def test_2026_csr_tiers_stop_at_250_percent(rules: TaxRules) -> None:
    tiers = rules.aca.cost_sharing_reduction_tiers.value
    assert [t.max_fpl_pct for t in tiers] == [Decimal("1.5"), Decimal("2.0"), Decimal("2.5")]
    assert [t.av_pct for t in tiers] == [Decimal("0.94"), Decimal("0.87"), Decimal("0.73")]
