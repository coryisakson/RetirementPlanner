"""Versioning of stored scenario JSON.

Every saved version records the `schema_version` of its scenario JSON. When the engine's Scenario
model changes shape, bump `SCHEMA_VERSION` and register a function that rewrites version N JSON
into version N + 1. Stored rows are never rewritten in place; JSON is upgraded when read (open,
run, diff, export) or imported, so old versions stay exactly as saved.
"""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import Any

SCHEMA_VERSION = 28

ScenarioJson = dict[str, Any]
Migration = Callable[[ScenarioJson], ScenarioJson]


def _v1_to_v2(data: ScenarioJson) -> ScenarioJson:
    """Step 8 (cliffs): health coverage, prior-year MAGI, location profile, law scenario.

    Version 1 had none of them; it reads as: default coverage (employer while working, Medicare
    from 65, else "other"), no prior MAGI, no location (Medicaid not evaluated) and current law.
    """
    data.setdefault(
        "health",
        {"coverage": [], "household_size": None, "prior_magi": {}, "near_cliff_margin": "5000"},
    )
    data.setdefault("location", None)
    data.setdefault("law", {"aca_subsidy_cliff": None})
    return data


def _v2_to_v3(data: ScenarioJson) -> ScenarioJson:
    """Step 9a (strategies): a `strategy` section and a display name per person.

    Version 2 had neither; it reads as the baseline withdrawal order with no Roth conversions,
    no gain harvest and no QCDs, which is exactly how version 2 plans were projected, so their
    numbers do not change. Names are blank (labels fall back to "Taxpayer" / "Spouse")."""
    data.setdefault(
        "strategy",
        {
            "withdrawal": {"kind": "baseline", "ceiling": "bracket_12", "fill_beyond_need": False},
            "roth_conversion": {"kind": "none"},
            "ltcg_harvest": False,
            "charitable_giving": "0.00",
            "use_qcd": False,
            "terminal_tax_rate": "0.00",
        },
    )
    for who in ("taxpayer", "spouse"):
        person = data.get(who)
        if isinstance(person, dict):
            person.setdefault("name", "")
    return data


def _v3_to_v4(data: ScenarioJson) -> ScenarioJson:
    """Step 9b (locations, mortgage): profile copies, a location timeline, a mortgage, a home and
    FX assumptions.

    Version 3 had none; it reads as no timeline (every year uses the step 8 `location`, with no
    local tax), no mortgage, no home and no FX rates, which is exactly how version 3 plans were
    projected, so their numbers do not change."""
    data.setdefault("locations", [])
    data.setdefault("location_timeline", [])
    data.setdefault("mortgage", None)
    data.setdefault("home", None)
    assumptions = data.get("assumptions")
    if isinstance(assumptions, dict):
        assumptions.setdefault("fx", {})
    return data


def _v4_to_v5(data: ScenarioJson) -> ScenarioJson:
    """Step 10 (optimizer, comparison): comparison weights, and a Roth conversion plan may hold
    a fixed schedule, fill levels and limits.

    Version 4 had none; it reads as the default weights, an empty schedule and no limits, which
    is exactly how version 4 plans were projected, so their numbers do not change."""
    data.setdefault(
        "comparison",
        {
            "tax": "1",
            "cliff_costs": "1",
            "after_tax_value": "1",
            "ending_net_worth": "0",
            "shortfall_years": "1",
        },
    )
    strategy = data.get("strategy")
    conv = strategy.get("roth_conversion") if isinstance(strategy, dict) else None
    if isinstance(conv, dict):
        conv.setdefault("schedule", {})
        conv.setdefault("fill", {})
        conv.setdefault("limits", {})
    return data


def _v5_to_v6(data: ScenarioJson) -> ScenarioJson:
    """User-supplied location values: a profile value may carry `estimate`, `cross_check` and
    `cross_check_url` and a "Provided by ..." source; a health component may have a childless
    rate and age (health `childless` flag); asset taxes may hold a multiplier (Hebesatz) and a
    base amount (Grundsteuermessbetrag).

    All are optional with defaults that mean "not used" (not estimated, no cross-check, not
    childless, no multiplier), so version 5 profile copies read and project exactly as saved;
    nothing is rewritten. A v5 Stuttgart copy keeps its null care rate and still blocks until
    the user fills it in or copies the updated seed."""
    return data


# Step 11: the German inheritance stub's relationship rows, re-keyed to heir relationships with
# their 15(1) ErbStG tax class. "class II" stands for siblings and nieces/nephews alike.
_OLD_GERMAN_CLASSES = {
    "spouse": [("spouse", "I")],
    "child": [("child", "I")],
    "grandchild": [("grandchild", "I")],
    "other class I": [("parent", "I")],
    "class II": [("sibling", "II"), ("niece_nephew", "II")],
    "class III": [("other", "III")],
}
_IDAHO_NO_INHERITANCE_TAX = {
    "value": [],
    "source": "https://tax.idaho.gov/taxes/estates-and-taxes/",
    "verified": "2026-11-30",
    "note": "Idaho State Tax Commission: 'Idaho has no gift tax or inheritance tax, and its "
    "estate tax for deaths expired in 2004.'",
}


def _v6_to_v7(data: ScenarioJson) -> ScenarioJson:
    """Step 11 (inheritance): death years per person and an `estate` section (heirs, beneficiary
    designations, survivor settings), all optional; accounts may be held as a spouse's
    inherited IRA (`inherited_from`).

    Version 6 had none of them; it reads as no death year (both people live to the end, as
    before), no heirs (no net-to-heirs figures) and the default survivor settings, so version 6
    plans project exactly as saved. The inheritance stub of old profile copies, unused before
    step 11, is brought to the new shape: the Stuttgart rows get their tax classes and heir
    relationships, and an Idaho (us-id-mccall) copy whose bands were null gets the verified
    "no inheritance tax". Other values are not touched."""
    profiles = [p for p in data.get("locations") or [] if isinstance(p, dict)]
    if isinstance(data.get("location"), dict):
        profiles.append(data["location"])
    for p in profiles:
        inh = p.get("inheritance")
        if not isinstance(inh, dict):
            continue
        rows = inh.get("exemptions") or []
        old_german = all(
            isinstance(r, dict)
            and "tax_class" not in r
            and r.get("relationship") in _OLD_GERMAN_CLASSES
            for r in rows
        )
        if rows and old_german:
            inh["exemptions"] = [
                {**r, "relationship": rel, "tax_class": cls}
                for r in rows
                for rel, cls in _OLD_GERMAN_CLASSES[r["relationship"]]
            ]
        bands = inh.get("bands")
        if p.get("id") == "us-id-mccall" and isinstance(bands, dict) and bands.get("value") is None:
            inh["bands"] = dict(_IDAHO_NO_INHERITANCE_TAX)
    return data


def _v7_to_v8(data: ScenarioJson) -> ScenarioJson:
    """Step 12 (Monte Carlo, withdrawal strategies): a spending strategy in `spending` and a
    market model in `market`.

    Version 7 had neither; it reads as the "fixed" spending strategy (the plan's annual spending,
    indexed) and the "fixed" market model (the fixed returns and inflation assumption), which is
    exactly how version 7 plans were projected, so their numbers do not change."""
    spending = data.get("spending")
    if isinstance(spending, dict):
        spending.setdefault("strategy", {"kind": "fixed"})
    data.setdefault("market", {"model": "fixed"})
    return data


def _v8_to_v9(data: ScenarioJson) -> ScenarioJson:
    """Step 12b (recommendations): recommendation weights and settings, an optional household
    allocation (stock share, glide path, asset location) and per-location withdrawal policies.

    Version 8 had none; it reads as the balanced weights, no allocation plan (each account keeps
    its own mix) and one withdrawal policy for every year, which is exactly how version 8 plans
    were projected, so their numbers do not change."""
    data.setdefault(
        "recommendation",
        {
            "weights": {
                "spending": "1",
                "success": "1",
                "stability": "1",
                "heirs": "1",
                "worst_case": "1",
            },
            "preset": "balanced",
            "min_success_rate": None,
            "paths": 100,
        },
    )
    data.setdefault("allocation", None)
    strategy = data.get("strategy")
    if isinstance(strategy, dict):
        strategy.setdefault("withdrawal_by_location", {})
    return data


def _v9_to_v10(data: ScenarioJson) -> ScenarioJson:
    """FEIE checkboxes: a timeline segment may hold a Form 2555 claim per person, and a location
    profile names its row of the IRS housing-limit notice (`feie_housing_location`).

    Version 9 had neither; every segment reads as no claim (the exclusion is off, as before), so
    version 9 plans project exactly as saved. A Stuttgart profile copy (id "de-stuttgart") gets
    the seed's row "DE-stuttgart", which is read only when a housing exclusion is claimed."""
    for seg in data.get("location_timeline") or []:
        if isinstance(seg, dict):
            seg.setdefault("feie", {})
    for p in data.get("locations") or []:
        if isinstance(p, dict) and p.get("id") == "de-stuttgart":
            p.setdefault("feie_housing_location", "DE-stuttgart")
    return data


def _v10_to_v11(data: ScenarioJson) -> ScenarioJson:
    """SOFA exemption: a timeline segment may zero German local health premiums and local income
    tax. Version 10 had no such switch; every segment reads as not exempt, as before."""
    for seg in data.get("location_timeline") or []:
        if isinstance(seg, dict):
            seg.setdefault("sofa_exemption", False)
    return data


def _v11_to_v12(data: ScenarioJson) -> ScenarioJson:
    """ACA cliff strategies: a MAGI cap as a share of the poverty line with a safety buffer on
    conversion limits and the `fill_to_threshold` ACA target, and the same cap on withdrawal
    policies (`cap_fill`), and the law-scenario switch for CSR cost sharing on medical spend.
    Version 11 had none of them; every plan reads as uncapped with the 400%
    target, which is how version 11 plans were projected."""
    law = data.get("law")
    if isinstance(law, dict):
        law.setdefault("aca_cost_sharing", None)
    strategy = data.get("strategy")
    withdrawals = [strategy.get("withdrawal")] if isinstance(strategy, dict) else []
    if isinstance(strategy, dict) and isinstance(strategy.get("withdrawal_by_location"), dict):
        withdrawals += list(strategy["withdrawal_by_location"].values())
    for w in withdrawals:
        if isinstance(w, dict):
            w.setdefault("magi_cap_fpl_pct", None)
            w.setdefault("magi_buffer_usd", 0)
    conv = strategy.get("roth_conversion") if isinstance(strategy, dict) else None
    if isinstance(conv, dict):
        conv.setdefault("aca_target_fpl_pct", 400)
        limits = conv.get("limits")
        if isinstance(limits, dict):
            limits.setdefault("aca_fpl_pct", None)
            limits.setdefault("aca_buffer_usd", 0)
    return data


def _v12_to_v13(data: ScenarioJson) -> ScenarioJson:
    """Further owned properties, each taxed at its own location's property-tax rate. Version 12
    had none; every plan reads as owning no property besides the `home`, as before."""
    data.setdefault("properties", [])
    return data


def _v13_to_v14(data: ScenarioJson) -> ScenarioJson:
    """A state of domicile whose income tax runs while living abroad. Version 13 had none; every
    plan reads as having no domicile tax, as before."""
    data.setdefault("domicile_state_id", None)
    return data


def _v14_to_v15(data: ScenarioJson) -> ScenarioJson:
    """A plan-level "never claim Social Security" switch. Version 14 had none; every plan reads as
    paying Social Security from the entered PIAs, as before."""
    data.setdefault("never_claim_social_security", False)
    return data


def _v15_to_v16(data: ScenarioJson) -> ScenarioJson:
    """A plan-level "claim at 62 and reinvest" switch. Version 15 had none; every plan reads as
    claiming at its own claim ages and spending the benefit, as before."""
    data.setdefault("ss_claim_early_reinvest", False)
    return data


def _v16_to_v17(data: ScenarioJson) -> ScenarioJson:
    """An asset mix for the account that holds reinvested Social Security. Version 16 had none;
    every plan reads as mirroring its brokerage account's mix (None)."""
    data.setdefault("ss_reinvest_asset_mix", None)
    return data


def _v17_to_v18(data: ScenarioJson) -> ScenarioJson:
    """Assessed-to-market ratio on the home and on each property. Version 17 had none; every home
    and property reads as assessed at market value (1), as before. The ratio is a default on
    nested models, so reading would fill it anyway; it is written here so the stored shape is
    explicit."""
    home = data.get("home")
    if isinstance(home, dict):
        home.setdefault("assessed_ratio", "1")
    for prop in data.get("properties") or []:
        if isinstance(prop, dict):
            prop.setdefault("assessed_ratio", "1")
    return data


def _v18_to_v19(data: ScenarioJson) -> ScenarioJson:
    """Sale and rental settings on the home and on each property. Version 18 had none; every
    home and property reads as before: a sold one gets the default sale terms (cost basis = the
    start value, 6% selling costs, proceeds into the first taxable account), a rented one with no
    rent has no rental income. Written here so the stored shape is explicit."""
    sale: dict[str, Any] = {
        "purchase_basis": None,
        "selling_cost_pct": "0.06",
        "sale_proceeds_to": None,
    }
    home = data.get("home")
    if isinstance(home, dict):
        for k, v in {**sale, "primary_residence": True}.items():
            home.setdefault(k, v)
    rental: dict[str, Any] = {
        "monthly_rent": "0",
        "rent_growth": None,
        "vacancy_pct": "0.05",
        "rental_expenses_annual": "0",
        "depreciate": True,
        "depreciable_basis": None,
    }
    for prop in data.get("properties") or []:
        if isinstance(prop, dict):
            for k, v in {**sale, **rental}.items():
                prop.setdefault(k, v)
    return data


def _v19_to_v20(data: ScenarioJson) -> ScenarioJson:
    """Cap on the medical expenses an HSA pays while its owner works. Version 19 had none; every
    HSA reads as before (null: it pays all the household's medical expenses). Written here so the
    stored shape is explicit."""
    for plan in data.get("accounts") or []:
        contributions = plan.get("contributions") if isinstance(plan, dict) else None
        if isinstance(contributions, dict):
            contributions.setdefault("hsa_medical_while_working", None)
    return data


def _v20_to_v21(data: ScenarioJson) -> ScenarioJson:
    """Leftover income while working is spent, not deposited (engine rule, no new field). The JSON
    shape is unchanged; the version marks that saved results change by design."""
    return data


def _v21_to_v22(data: ScenarioJson) -> ScenarioJson:
    """Explicit reinvestment. `sale_proceeds_to` None now means the proceeds are SPENT (it used to
    pick the first taxable account); a set account is kept and reinvests all of the proceeds. The
    surplus of a non-working year is spent unless `reinvest_surplus` is on (new, off); no saved
    plan had a separate surplus account. Roth conversions pay their tax from withdrawals unless
    `tax_paid_from` says "leftover". Results change by design."""
    data.setdefault("reinvest_surplus", False)
    data.setdefault("reinvest_surplus_to", None)
    home = data.get("home")
    for item in [home, *(data.get("properties") or [])]:
        if isinstance(item, dict):
            item.setdefault("sale_reinvest_pct", "1")
    strategy = data.get("strategy")
    plan = strategy.get("roth_conversion") if isinstance(strategy, dict) else None
    if isinstance(plan, dict):
        plan.setdefault("tax_paid_from", "withdrawals")
    return data


def _v22_to_v23(data: ScenarioJson) -> ScenarioJson:
    """Roth conversions pay their tax from the working-year leftover by default: the leftover is
    spending money, so converting while working should not draw extra withdrawals. Every saved
    conversion plan is set to \"leftover\" (v22 stored \"withdrawals\" only as a migration default).
    Years nobody works still use withdrawals. Results change by design."""
    strategy = data.get("strategy")
    plan = strategy.get("roth_conversion") if isinstance(strategy, dict) else None
    if isinstance(plan, dict):
        plan["tax_paid_from"] = "leftover"
    return data


def _v23_to_v24(data: ScenarioJson) -> ScenarioJson:
    """Alternative holdings (metals, crypto, art and collectibles) are a new account kind. The
    change is additive: no saved plan has one, so the JSON is returned untouched and every
    existing plan projects exactly as before."""
    return data


def _v24_to_v25(data: ScenarioJson) -> ScenarioJson:
    """Dated extra contributions (`contributions.extra`) and a fixed return per account
    (`return_override`) are new optional fields. The change is additive: no saved plan has either,
    so the JSON is returned untouched and every existing plan projects exactly as before."""
    return data


def _v25_to_v26(data: ScenarioJson) -> ScenarioJson:
    """Health costs by phase (`health.costs`) are a new optional field and the computed health
    premiums (ACA net of credit, Medicare Part B, IRMAA) are now charged to the year's cash need.
    The JSON is returned untouched: no saved plan has per-phase costs, so `spending.medical_annual`
    stays the out-of-pocket figure. Plans saved earlier project with the new premium charge (their
    spending was entered without it, or with it: the app shows a one-time notice)."""
    return data


def _v26_to_v27(data: ScenarioJson) -> ScenarioJson:
    """`assumptions.health_inflation` is a new optional field (a separate yearly rate for entered
    health costs). The change is additive: the JSON is returned untouched and saved plans keep
    projecting exactly as before because the model defaults it to `None` (general inflation)."""
    return data


def _v27_to_v28(data: ScenarioJson) -> ScenarioJson:
    """`employer_plan.employer_match` is a new optional field: the employer-match part of the
    `pre_tax` total (entry convenience; the engine reads `pre_tax`).
    The JSON is returned untouched: the model defaults it to 0 and saved totals are unchanged."""
    return data


# from_version -> function producing from_version + 1
MIGRATIONS: dict[int, Migration] = {
    1: _v1_to_v2,
    2: _v2_to_v3,
    3: _v3_to_v4,
    4: _v4_to_v5,
    5: _v5_to_v6,
    6: _v6_to_v7,
    7: _v7_to_v8,
    8: _v8_to_v9,
    9: _v9_to_v10,
    10: _v10_to_v11,
    11: _v11_to_v12,
    12: _v12_to_v13,
    13: _v13_to_v14,
    14: _v14_to_v15,
    15: _v15_to_v16,
    16: _v16_to_v17,
    17: _v17_to_v18,
    18: _v18_to_v19,
    19: _v19_to_v20,
    20: _v20_to_v21,
    21: _v21_to_v22,
    22: _v22_to_v23,
    23: _v23_to_v24,
    24: _v24_to_v25,
    25: _v25_to_v26,
    26: _v26_to_v27,
    27: _v27_to_v28,
}


class UnsupportedSchemaVersion(ValueError):
    def __init__(self, found: object) -> None:
        super().__init__(
            f"unsupported scenario schema_version {found!r}: this app reads versions 1 to "
            f"{SCHEMA_VERSION}; a newer file needs a newer app"
        )
        self.found = found


def upgrade_scenario(
    data: ScenarioJson,
    from_version: int,
    *,
    migrations: dict[int, Migration] | None = None,
    target: int = SCHEMA_VERSION,
) -> ScenarioJson:
    """Return `data` rewritten from `from_version` to `target` (the input is not modified)."""
    steps = MIGRATIONS if migrations is None else migrations
    if isinstance(from_version, bool) or not isinstance(from_version, int):
        raise UnsupportedSchemaVersion(from_version)
    if from_version < 1 or from_version > target:
        raise UnsupportedSchemaVersion(from_version)
    out = copy.deepcopy(data)
    for v in range(from_version, target):
        if v not in steps:
            raise UnsupportedSchemaVersion(from_version)
        out = steps[v](out)
    return out
