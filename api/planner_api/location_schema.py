"""The complete JSON Schema of a location profile, with a plain-English description per field.

Built from the pydantic model (`LocationProfile.model_json_schema()`, refs kept) and then tidied:
titles dropped, the ten generated `ProfileLeaf_<type>` definitions renamed (`RateLeaf`, ...) and
folded onto one shared `ProfileLeaf`, and every field given its description from `FIELD_GUIDE`
below. The model itself is not touched. `scripts/export_location_schema.py` writes the result to
`docs/location-profile.schema.json`; a test fails when that file drifts or a field has no guide.

Guide text is read by an AI chat (see `location_prompt.py`) and by people, so it says what the
field means, its unit (fractions, local currency, start-year dollars) and what to do when unknown.
"""

from __future__ import annotations

import json
from typing import Any

from planner_engine.locations import LocationProfile

# "<Model>.<field>" -> description; "<Model>" -> what the whole object is.
FIELD_GUIDE: dict[str, str] = {
    "LocationProfile": (
        "One place a household might live: its local income tax, property tax, health cost, "
        "living cost and inheritance tax. US federal tax is always computed separately."
    ),
    "LocationProfile.id": (
        "Unique lowercase slug, e.g. us-id-boise, it-sulmona. Pattern: country-region-place."
    ),
    "LocationProfile.name": "Display name, e.g. 'Boise, Idaho'.",
    "LocationProfile.country": "ISO 3166-1 alpha-2 country code, upper case (US, IT, DE).",
    "LocationProfile.region": "State or province code (ID, TX, BY) or null for a whole country.",
    "LocationProfile.currency": (
        "ISO 4217 code (USD, EUR). Every amount in this profile is in this currency."
    ),
    "LocationProfile.us_resident": (
        "true when US-resident rules (ACA marketplace, Medicaid) apply while living here: true "
        "for any US place, false abroad."
    ),
    "LocationProfile.fpl_area": (
        "Which US poverty-guideline table applies: alaska, hawaii or contiguous_48_and_dc "
        "(default; use it abroad)."
    ),
    "LocationProfile.medicaid_expansion": (
        "Leaf: true if the state covers the ACA adult group (adults 19-64 up to 138% of poverty), "
        "false if not. If unknown or not in the US, use the null leaf with a todo."
    ),
    "LocationProfile.local_tax": (
        "Local income tax (state tax in the US, national tax abroad). null when the place has none "
        "or it cannot be resolved; the profile then adds no local tax."
    ),
    "LocationProfile.special_regime": (
        "A flat-rate regime for foreign income (e.g. Italy's 7% retiree regime). null if none "
        "or unknown."
    ),
    "LocationProfile.asset_taxes": (
        "Yearly taxes on assets and a home owned here. Omit to keep the defaults (no asset tax "
        "entered)."
    ),
    "LocationProfile.health": (
        "Health cost while living here. US: kind us_cliffs. Abroad: a kind whose amounts are "
        "known, else a fixed_annual with a null leaf."
    ),
    "LocationProfile.living_cost": (
        "Spending here relative to the baseline. Omit to keep multiplier 1 and extra_annual 0."
    ),
    "LocationProfile.inheritance": (
        "Inheritance tax each heir pays. null if unknown; an empty bands list (with source) "
        "means the place has none."
    ),
    "LocationProfile.feie_housing_location": (
        "Row id of the IRS foreign-housing table (e.g. IT-rome) for the US foreign earned income "
        "exclusion. null for US places and when unknown."
    ),
    "LocationProfile.notes": ("Free text. End it with a short list of what could not be resolved."),
    # --- the leaf wrapper ----------------------------------------------------------------------
    "ProfileLeaf": (
        "A sourced value: {value, source, verified} or {value: null, todo}. Use the null form "
        "for anything not known with confidence; never invent a number."
    ),
    "ProfileLeaf.value": "The value, or null when unknown (then todo is required).",
    "ProfileLeaf.source": (
        "Official page name/URL the value came from. For a value an AI chat supplies: "
        "'Provided by AI chat (unverified): <official page name>'."
    ),
    "ProfileLeaf.verified": (
        "Date the value was entered or checked. AI replies write false (never true); the app "
        "stores the entry date and keeps the 'unverified' source text."
    ),
    "ProfileLeaf.todo": "Required when value is null: 'TODO(verify) <what is missing>'.",
    "ProfileLeaf.note": "Optional quote or explanation of where the value comes from.",
    "ProfileLeaf.indexed": "true when the amount rises with inflation by law (thresholds).",
    "ProfileLeaf.projected_from": "Set by the app. Leave out.",
    "ProfileLeaf.estimate": "true when the value is a rough estimate the user should edit.",
    "ProfileLeaf.cross_check": "Optional note on checking the value against an official page.",
    "ProfileLeaf.cross_check_url": "Optional official page used for that check.",
    "BoolLeaf": "A leaf holding true or false.",
    "BoolLeaf.value": "true, false, or null when unknown.",
    "IntLeaf": "A leaf holding a whole number.",
    "IntLeaf.value": "A whole number (years, age), or null when unknown.",
    "RateLeaf": "A leaf holding a rate as a fraction.",
    "RateLeaf.value": "Fraction between 0 and 1 (0.05 = 5%), or null when unknown.",
    "MoneyLeaf": "A leaf holding an amount of money.",
    "MoneyLeaf.value": "Amount, 0 or more, in the profile currency, start-year dollars; or null.",
    "MultiplierLeaf": "A leaf holding a multiplier.",
    "MultiplierLeaf.value": "Multiplier 0 to 50 (Hebesatz 160% is 1.60), or null when unknown.",
    "PerHouseholdLeaf": "A leaf holding a single and a joint amount.",
    "PerHouseholdLeaf.value": "{single, joint} amounts in the profile currency, or null.",
    "ScheduleLeaf": "A leaf holding a progressive tax schedule.",
    "ScheduleLeaf.value": "A Schedule object, or null when the rates are not known.",
    "InheritanceBandsLeaf": "A leaf holding inheritance-tax bands.",
    "InheritanceBandsLeaf.value": "List of bands ([] means no inheritance tax), or null.",
    "YearSharesLeaf": "A leaf holding taxable shares by start year.",
    "YearSharesLeaf.value": "List of {from_year, share}, or null when unknown.",
    # --- pieces --------------------------------------------------------------------------------
    "PerHousehold": "An amount for a single filer and for a couple assessed jointly.",
    "PerHousehold.single": "Amount for one filer, profile currency, 0 or more.",
    "PerHousehold.joint": "Amount for a couple filing jointly, profile currency, 0 or more.",
    "LocalBracket": "One marginal bracket of a schedule.",
    "LocalBracket.over": "Income above which the rate applies (first bracket starts at 0).",
    "LocalBracket.rate": "Marginal rate as a fraction (0.053 = 5.3%).",
    "Zone": "One zone of a formula tariff: tax = (a*t + b)*t + c, t = (x - base) / divisor.",
    "Zone.start": "Income where the zone starts (first zone starts at 0).",
    "Zone.base": "Amount subtracted from income before dividing.",
    "Zone.divisor": "Divisor for t (above 0).",
    "Zone.a": "Quadratic coefficient (0 for a linear zone).",
    "Zone.b": "Linear coefficient.",
    "Zone.c": "Constant term.",
    "Schedule": "A progressive tariff. Use brackets unless the law gives a formula.",
    "Schedule.kind": "brackets (marginal bracket list) or zones (formula tariff).",
    "Schedule.brackets": "Brackets in ascending order, the first with over 0. Empty for zones.",
    "Schedule.zones": "Formula zones in ascending order. Empty for brackets.",
    "TaxTable": "The progressive tax of one tax year.",
    "TaxTable.tax_year": "Year the table is written for, e.g. 2026.",
    "TaxTable.schedule": "Single-filer schedule (also used for a couple unless joint says else).",
    "TaxTable.joint": (
        "How a couple is taxed: splitting (twice the tax on half), joint_schedule (own table), "
        "individual (each person taxed alone on half)."
    ),
    "TaxTable.joint_schedule": "Couple schedule; required when joint is joint_schedule.",
    "TaxTable.round_down": "true when the base and tax are rounded down to whole units.",
    "TaxTable.indexed": "true when thresholds rise with inflation by law.",
    "FlatGroup": "Income taxed apart from the schedule at one flat rate.",
    "FlatGroup.label": "Name of the group, e.g. 'Capital income tax'.",
    "FlatGroup.rate": "Flat rate as a fraction.",
    "FlatGroup.allowance": "Allowance deducted from the group's income first; null if none.",
    "YearShare": "Taxable share of a benefit by the year it started.",
    "YearShare.from_year": "First start year this share applies to.",
    "YearShare.share": "Taxable share as a fraction.",
    "IncomeTreatment": (
        "How one income type is taxed locally. schedule: added to the progressive base; "
        "flat: taxed in a flat group; exempt: left out."
    ),
    "IncomeTreatment.method": "schedule, flat or exempt.",
    "IncomeTreatment.flat_group": "Key into flat_groups; set exactly when method is flat.",
    "IncomeTreatment.taxable_share": "Share of the amount taxed (fraction); null means all of it.",
    "IncomeTreatment.share_by_start_year": (
        "Taxable share by the year the benefit started, instead of taxable_share; else null."
    ),
    "IncomeTreatment.us_taxes": (
        "false only if a tax treaty leaves this income to the place of residence even for US "
        "citizens. Default true."
    ),
    "IncomeTreatment.credit": (
        "full: local tax on it can be credited against US tax; none: no credit (US states)."
    ),
    "IncomeTreatment.treaty_note": "Plain-English treaty or law note for this income type.",
    "IncomeTreatment.treaty_source": "Official page for the treaty or law note.",
    "IncomeTreatment.assumption": "Set when this treatment is a modelling choice, not a rule.",
    "Surcharge": "A tax on the income tax (on_tax) or on the progressive base (on_base).",
    "Surcharge.key": "Short unique key, e.g. regional.",
    "Surcharge.label": "Display name.",
    "Surcharge.kind": "on_tax (rate x the tax) or on_base (rate x the taxable base).",
    "Surcharge.applies_to": "schedule or a flat_groups key; the tax an on_tax surcharge uses.",
    "Surcharge.rate": "Rate as a fraction. Use the null leaf if unknown.",
    "Surcharge.exemption": "Charged only when the tax exceeds this; null if always charged.",
    "Surcharge.phase_in_rate": "Cap: at most this rate x (tax - exemption); null if none.",
    "Surcharge.note": "Optional note.",
    "LocalTax": "Local income tax.",
    "LocalTax.base": (
        "federal_taxable_income: start from US taxable income (a US state); local_income: add up "
        "the income types taxed on the schedule (a foreign country)."
    ),
    "LocalTax.tables": "Tax tables in ascending, unique tax years (at least one).",
    "LocalTax.income": (
        "A treatment for EVERY income type: wages, pensions, pretax_distributions, "
        "roth_distributions, roth_conversions, social_security, interest_dividends, capital_gains."
    ),
    "LocalTax.flat_groups": "Flat-rate groups by key, used by income treatments. Default {}.",
    "LocalTax.surcharges": "Surcharges on the tax or base. Default [].",
    "LocalTax.foreign_tax_credit": (
        "true for a foreign country: local tax is credited against US tax. false for a US state."
    ),
    "LocalTax.note": "Assumptions and what is not modelled.",
    "EligibilityItem": "One personal condition of a special regime that the user ticks.",
    "EligibilityItem.key": "Short unique key.",
    "EligibilityItem.label": "The condition in plain words.",
    "EligibilityItem.ticked": "Always false in a new profile; the user ticks it.",
    "EligibilityItem.source": "Official page for the condition.",
    "SpecialRegime": "A flat rate on foreign-source income in place of the normal local tax.",
    "SpecialRegime.name": "Name of the regime.",
    "SpecialRegime.rate": "Flat rate as a fraction.",
    "SpecialRegime.covers": "Income types taxed at the regime rate.",
    "SpecialRegime.duration_years": "Number of years the regime lasts.",
    "SpecialRegime.start_year": "Year the regime starts; null means the year of the move.",
    "SpecialRegime.checklist": "Eligibility conditions; the regime needs every one ticked.",
    "SpecialRegime.exempts_asset_taxes": "true if foreign-asset and property taxes are waived.",
    "SpecialRegime.note": "Optional note.",
    "AssetTaxes": "Yearly taxes on what the household owns while living here.",
    "AssetTaxes.financial_assets_rate": "Yearly rate on account balances; null if none/unknown.",
    "AssetTaxes.foreign_property_rate": "Yearly rate on a home in another country; null if none.",
    "AssetTaxes.home_property_rate": (
        "Yearly property tax as a fraction of home value (0.0047 = 0.47%). Not for Germany-style "
        "multiplier systems; null if unknown."
    ),
    "AssetTaxes.home_exemption_share": "Homeowner exemption: share of value exempt; null if none.",
    "AssetTaxes.home_exemption_cap": "Cap on the exempt amount, profile currency; null if none.",
    "AssetTaxes.home_multiplier": (
        "Municipal multiplier for base-amount systems (Hebesatz 160% is 1.60). Not with "
        "home_property_rate."
    ),
    "AssetTaxes.home_base_amount": "User input per home. Leave null.",
    "AssetTaxes.note": "Optional note.",
    "RateComponent": "One health contribution rate.",
    "RateComponent.label": "Name of the contribution.",
    "RateComponent.rate": "Rate on income as a fraction.",
    "RateComponent.childless_rate": "Rate for childless people; goes with childless_from_age.",
    "RateComponent.childless_from_age": "Age from which childless_rate applies.",
    "AgePremium": "A yearly health premium from an age.",
    "AgePremium.from_age": "Age from which this premium applies.",
    "AgePremium.annual": "Yearly premium per person, profile currency, start-year dollars.",
    "LocalHealth": (
        "Health cost here. us_cliffs: ACA/Medicaid/Medicare through the US modules (nothing "
        "extra). percent_of_income, fixed_annual, premium_by_age: local cost. none: no cost."
    ),
    "LocalHealth.kind": (
        "us_cliffs, percent_of_income, fixed_annual, premium_by_age or none. Unknown abroad: "
        "fixed_annual with a null minimum_annual leaf."
    ),
    "LocalHealth.components": "Contribution rates for percent_of_income. Default [].",
    "LocalHealth.childless": "Household has no children; leave false.",
    "LocalHealth.income_types": "Income types the contributions are charged on. Default [].",
    "LocalHealth.income_cap": "Yearly income cap per person for contributions; null if none.",
    "LocalHealth.minimum_annual": (
        "Yearly cost per person (fixed_annual) or the minimum (percent_of_income); profile "
        "currency, start-year dollars. Use the null leaf if unknown."
    ),
    "LocalHealth.premiums": "Premiums by age for premium_by_age. Default [].",
    "LocalHealth.note": "Optional note: what the figure covers.",
    "LocalHealth.estimates": "Sourced premium and out-of-pocket by phase. Default []; leave empty.",
    "HealthEstimate": "A sourced yearly health cost estimate for one phase.",
    "HealthEstimate.phase": "working, before_65 or age_65_plus.",
    "HealthEstimate.premium": "Yearly premium per person; null if not given.",
    "HealthEstimate.out_of_pocket": "Yearly out-of-pocket per person; null if not given.",
    "HealthEstimate.currency": "Three-letter currency code.",
    "HealthEstimate.source": "https:// URL of the source.",
    "HealthEstimate.as_of": "Date of the figure (YYYY-MM-DD).",
    "HealthEstimate.note": "Optional note.",
    "LivingCost": "Spending here relative to the baseline. User assumptions, not rules.",
    "LivingCost.multiplier": "Baseline spending x this (1 = same as now). Above 0, at most 10.",
    "LivingCost.extra_annual": "Extra yearly spending (e.g. rent), profile currency, start-year.",
    "LivingCost.note": "Optional note.",
    "InheritanceClass": "One relationship's allowance and tax class.",
    "InheritanceClass.relationship": (
        "spouse, child, grandchild, parent, sibling, niece_nephew or other."
    ),
    "InheritanceClass.exemption": "Allowance per heir, profile currency; null leaf if unknown.",
    "InheritanceClass.tax_class": "Key into each band's rates; null if there is one class.",
    "InheritanceClass.extra_exemption": "Second allowance on top; null if none.",
    "InheritanceBand": "One band of the inheritance tax.",
    "InheritanceBand.up_to": "Upper limit of the band (taxable amount); null for the last band.",
    "InheritanceBand.rates": "Rate (fraction) by tax class key.",
    "InheritanceTax": "Inheritance tax each heir pays on what they receive.",
    "InheritanceTax.method": (
        "whole_amount (the band's rate applies to all of it) or marginal (each band's rate to "
        "the part inside)."
    ),
    "InheritanceTax.exemptions": "Allowance per relationship. Default [].",
    "InheritanceTax.bands": "Bands leaf; [] with a source means no tax; null leaf if unknown.",
    "InheritanceTax.note": "Optional note.",
}

# Generated definition name -> readable one: the first marker found in it wins (the rate and
# multiplier names also contain the money marker, so they come first).
_LEAF_NAMES = (
    ("Le_le_50", "MultiplierLeaf"),
    ("Le_le_1", "RateLeaf"),
    ("Decimal", "MoneyLeaf"),
    ("PerHousehold", "PerHouseholdLeaf"),
    ("Schedule", "ScheduleLeaf"),
    ("InheritanceBand", "InheritanceBandsLeaf"),
    ("YearShare", "YearSharesLeaf"),
    ("bool", "BoolLeaf"),
    ("int", "IntLeaf"),
)


def _leaf_name(generated: str) -> str:
    for marker, name in _LEAF_NAMES:
        if marker in generated:
            return name
    raise KeyError(generated)


def _walk(node: Any, fn: Any) -> Any:
    if isinstance(node, dict):
        return fn({k: _walk(v, fn) for k, v in node.items()})
    if isinstance(node, list):
        return [_walk(v, fn) for v in node]
    return node


def location_schema() -> dict[str, Any]:
    raw = LocationProfile.model_json_schema()
    renames = {k: _leaf_name(k) for k in raw["$defs"] if k.startswith("ProfileLeaf_")}
    if len(set(renames.values())) != len(renames):
        raise ValueError(f"leaf names collide: {renames}")

    def fix(node: dict[str, Any]) -> dict[str, Any]:
        node.pop("title", None)
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.rsplit("/", 1)[-1] in renames:
            node["$ref"] = "#/$defs/" + renames[ref.rsplit("/", 1)[-1]]
        return node

    tidy = _walk(raw, fix)
    defs: dict[str, Any] = {}
    base_props: dict[str, Any] | None = None
    for name, node in tidy["$defs"].items():
        if name in renames:
            props = dict(node["properties"])
            value = props.pop("value")
            if base_props is None:
                base_props = {"value": {}, **props}
            defs[renames[name]] = {
                "allOf": [{"$ref": "#/$defs/ProfileLeaf"}],
                "properties": {"value": value},
                "required": ["value"],
                "type": "object",
            }
        else:
            defs[name] = node
    assert base_props is not None
    defs["ProfileLeaf"] = {
        "type": "object",
        "properties": base_props,
        "required": ["value"],
        "additionalProperties": False,
    }
    tidy["$defs"] = dict(sorted(defs.items()))

    missing: list[str] = []

    def describe(owner: str, node: dict[str, Any]) -> None:
        node.pop("description", None)
        if owner in FIELD_GUIDE:
            node["description"] = FIELD_GUIDE[owner]
        else:
            missing.append(owner)
        for field, prop in node.get("properties", {}).items():
            key = f"{owner}.{field}"
            if key in FIELD_GUIDE:
                prop["description"] = FIELD_GUIDE[key]
            else:
                missing.append(key)

    describe("LocationProfile", tidy)
    for name, node in tidy["$defs"].items():
        describe(name, node)
    if missing:
        raise KeyError(f"FIELD_GUIDE lacks: {', '.join(missing)}")
    return tidy


def schema_text() -> str:
    """The checked-in file's exact text."""
    return json.dumps(location_schema(), indent=2, ensure_ascii=False) + "\n"


def _type(prop: dict[str, Any]) -> str:
    if "$ref" in prop:
        return str(prop["$ref"]).rsplit("/", 1)[-1]
    if "enum" in prop:
        return "|".join(str(v) for v in prop["enum"])
    if "anyOf" in prop:
        parts = prop["anyOf"]
        if any(p.get("type") == "number" for p in parts):  # a Decimal: number or numeric string
            parts = [p for p in parts if p.get("type") != "string"]
        return " | ".join(dict.fromkeys(_type(p) for p in parts))
    kind = prop.get("type", "any")
    bounds = ""
    lo = prop.get("minimum", prop.get("exclusiveMinimum"))
    hi = prop.get("maximum")
    if lo is not None or hi is not None:
        op = ">" if "exclusiveMinimum" in prop else ">="
        bounds = (f" {op}{lo}" if lo is not None else "") + (f" <={hi}" if hi is not None else "")
    if kind == "array":
        return f"[{_type(prop.get('items', {}))}]"
    if kind == "object" and "additionalProperties" in prop:
        return f"{{key: {_type(prop['additionalProperties'])}}}"
    if kind == "string" and "pattern" in prop:
        return f"string /{prop['pattern']}/"
    return f"{kind}{bounds}"


# Left out of the prompt's compact schema (see `compact_schema`).
PROMPT_HIDDEN_OBJECTS = frozenset({"HealthEstimate"})
PROMPT_HIDDEN_FIELDS = frozenset({("LocalHealth", "estimates")})


def compact_schema(schema: dict[str, Any] | None = None) -> dict[str, dict[str, str]]:
    """The schema as `{object: {field: type}}`: names, types, enums, ranges, defaults and which
    fields are required (a trailing `*`), without the prose. Small enough to paste into a prompt;
    the full described schema is `location_schema()`. Health estimates are left out: they are values
    the user adds from a source, not something a model should fill in."""
    schema = schema or location_schema()
    out: dict[str, dict[str, str]] = {}
    for owner, node in [("LocationProfile", schema), *schema["$defs"].items()]:
        if owner in PROMPT_HIDDEN_OBJECTS:
            continue
        required = set(node.get("required", ()))
        fields: dict[str, str] = {}
        props = node.get("properties", {})
        for name, prop in props.items():
            if (owner, name) in PROMPT_HIDDEN_FIELDS:
                continue
            text = _type(prop)
            default = prop.get("default")
            if isinstance(default, (str, int, float, bool)):  # object defaults: see the guide
                text += f" = {json.dumps(default)}"
            fields[name + ("*" if name in required else "")] = text
        out[owner] = fields
    return out
