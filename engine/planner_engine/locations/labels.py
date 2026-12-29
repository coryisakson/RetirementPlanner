"""Plain on-screen labels for a value inside a location profile (no dots or brackets)."""

from __future__ import annotations

import re

_TABLE: tuple[tuple[str, str], ...] = (
    (r"^\(profile\)$", "The place"),
    (r"^\(reply\)$", "The reply"),
    (r"^\(all values\)$", "Values"),
    (r"^id$", "Place ID"),
    (r"^name$", "Place name"),
    (r"^country$", "Country code"),
    (r"^region$", "State or region code"),
    (r"^currency$", "Currency code"),
    (r"^us_resident$", "US resident"),
    (r"^fpl_area$", "Poverty-line area"),
    (r"^medicaid_expansion$", "Medicaid expansion status"),
    (r"^local_tax$", "Local income tax"),
    (r"^local_tax\.tables\[(\d+)\]\.schedule$", "Income tax rates (table {0})"),
    (r"^local_tax\.tables\[(\d+)\]\.joint_schedule$", "Income tax rates for couples (table {0})"),
    (r"^local_tax\.surcharges\[(\d+)\]\.rate$", "Income tax surcharge rate ({0})"),
    (r"^local_tax\.flat_groups\.(\w+)\.rate$", "Flat tax rate ({0})"),
    (r"^local_tax\.income\.(\w+)\.", "Share of {0} taxed"),
    (r"^asset_taxes$", "Property and wealth taxes"),
    (r"^asset_taxes\.home_property_rate$", "Home property tax rate"),
    (r"^asset_taxes\.home_exemption_share$", "Homeowner exemption share"),
    (r"^asset_taxes\.home_exemption_cap$", "Homeowner exemption cap"),
    (r"^asset_taxes\.home_multiplier$", "Property tax multiplier"),
    (r"^asset_taxes\.home_base_amount$", "Property tax base amount"),
    (r"^asset_taxes\.financial_assets_rate$", "Tax on financial assets"),
    (r"^asset_taxes\.foreign_property_rate$", "Tax on a home abroad"),
    (r"^health$", "Health costs"),
    (r"^health\.minimum_annual$", "Yearly health cost per person"),
    (r"^health\.income_cap$", "Health contribution income cap"),
    (r"^health\.components\[(\d+)\]\.", "Health contribution rate ({0})"),
    (r"^living_cost$", "Living costs"),
    (r"^living_cost\.multiplier$", "Living-cost multiplier"),
    (r"^special_regime$", "Special tax regime"),
    (r"^special_regime\.rate$", "Special regime rate"),
    (r"^special_regime\.duration_years$", "Special regime duration"),
    (r"^inheritance$", "Inheritance tax"),
    (r"^inheritance\.bands$", "Inheritance tax bands"),
    (r"^inheritance\.exemptions\[(\d+)\]\.", "Inheritance allowance ({0})"),
)


def _words(key: str) -> str:
    text = key.replace("_", " ").strip()
    return text[:1].upper() + text[1:] if text else "This value"


def _group(g: str) -> str:
    """A captured key in words; a list index counts from 1 ("[0]" is the first)."""
    return str(int(g) + 1) if g.isdigit() else _words(g).lower()


def value_label(path: str) -> str:
    """A plain label for a profile path such as `local_tax.surcharges[0].rate`.

    A blocked-value path from a run (`location:<id>.<path>`) is labelled by its profile part.
    Unknown paths fall back to their last key in words, never dots or brackets.
    """
    path = re.sub(r"^location:[^.]+\.", "", path.strip())
    for pattern, text in _TABLE:
        m = re.search(pattern, path)
        if m:
            return text.format(*(_group(g) for g in m.groups()))
    keys = [k for k in re.split(r"[.\[\]]+", path) if k and not k.isdigit()]
    return _words(keys[-1]) if keys else "This value"
