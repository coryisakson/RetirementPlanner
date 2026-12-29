import type { LocationProfile } from "./api";
import { serverLabel } from "./errors";

/** Plain labels for a value inside a place (no dots or brackets). Same table as the engine's
 * `planner_engine/locations/labels.py`; tests/test_location_labels.py checks they match. */
const TABLE: [RegExp, string][] = [
  [/^\(profile\)$/, "The place"],
  [/^\(reply\)$/, "The reply"],
  [/^\(all values\)$/, "Values"],
  [/^id$/, "Place ID"],
  [/^name$/, "Place name"],
  [/^country$/, "Country code"],
  [/^region$/, "State or region code"],
  [/^currency$/, "Currency code"],
  [/^us_resident$/, "US resident"],
  [/^fpl_area$/, "Poverty-line area"],
  [/^medicaid_expansion$/, "Medicaid expansion status"],
  [/^local_tax$/, "Local income tax"],
  [/^local_tax\.tables\[(\d+)\]\.schedule$/, "Income tax rates (table {0})"],
  [/^local_tax\.tables\[(\d+)\]\.joint_schedule$/, "Income tax rates for couples (table {0})"],
  [/^local_tax\.surcharges\[(\d+)\]\.rate$/, "Income tax surcharge rate ({0})"],
  [/^local_tax\.flat_groups\.(\w+)\.rate$/, "Flat tax rate ({0})"],
  [/^local_tax\.income\.(\w+)\./, "Share of {0} taxed"],
  [/^asset_taxes$/, "Property and wealth taxes"],
  [/^asset_taxes\.home_property_rate$/, "Home property tax rate"],
  [/^asset_taxes\.home_exemption_share$/, "Homeowner exemption share"],
  [/^asset_taxes\.home_exemption_cap$/, "Homeowner exemption cap"],
  [/^asset_taxes\.home_multiplier$/, "Property tax multiplier"],
  [/^asset_taxes\.home_base_amount$/, "Property tax base amount"],
  [/^asset_taxes\.financial_assets_rate$/, "Tax on financial assets"],
  [/^asset_taxes\.foreign_property_rate$/, "Tax on a home abroad"],
  [/^health$/, "Health costs"],
  [/^health\.minimum_annual$/, "Yearly health cost per person"],
  [/^health\.income_cap$/, "Health contribution income cap"],
  [/^health\.components\[(\d+)\]\./, "Health contribution rate ({0})"],
  [/^living_cost$/, "Living costs"],
  [/^living_cost\.multiplier$/, "Living-cost multiplier"],
  [/^special_regime$/, "Special tax regime"],
  [/^special_regime\.rate$/, "Special regime rate"],
  [/^special_regime\.duration_years$/, "Special regime duration"],
  [/^inheritance$/, "Inheritance tax"],
  [/^inheritance\.bands$/, "Inheritance tax bands"],
  [/^inheritance\.exemptions\[(\d+)\]\./, "Inheritance allowance ({0})"],
];

const words = (key: string) => {
  const t = key.replace(/_/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "This value";
};
/** A captured key in words; a list index counts from 1 ("[0]" is the first). */
const group = (g: string) => (/^\d+$/.test(g) ? String(Number(g) + 1) : words(g).toLowerCase());

/** "local_tax.surcharges[0].rate" -> "Income tax surcharge rate (0)". A run's blocked path
 * (`location:<id>.<path>`) is labelled by its place part; unknown paths by their last key. */
export function valueLabel(path: string): string {
  const p = path.trim().replace(/^location:[^.]+\./, "");
  for (const [re, text] of TABLE) {
    const m = re.exec(p);
    if (m) return text.replace(/\{(\d)\}/g, (_, i: string) => group(m[Number(i) + 1]));
  }
  const keys = p.split(/[.[\]]+/).filter((k) => k && !/^\d+$/.test(k));
  return keys.length ? words(keys[keys.length - 1]) : "This value";
}

/** A blocked value from a comparison ("location:de-stuttgart.inheritance.bands (2040)") in words,
 * with the place's name: "Stuttgart, Germany: Inheritance tax bands (2040)". */
export function blockedLabel(text: string, places: LocationProfile[]): string {
  const m = /^(\S+?)(?: \((\d{4})\))?$/.exec(text.trim());
  if (!m) return text;
  const [, path, year] = m;
  const at = /^location:([^.]+)\./.exec(path);
  const place = at ? places.find((p) => p.id === at[1]) : undefined;
  const where = at ? `${place ? place.name || place.id : "A place"}: ` : "";
  const what = at ? valueLabel(path) : serverLabel(path);
  return `${where}${what}${year ? ` (${year})` : ""}`;
}

let regions: Intl.DisplayNames | null | undefined;

/** "DE" -> "Germany"; the code itself when the browser has no name for it. */
export function countryName(code: string): string {
  if (regions === undefined) {
    try {
      regions = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      regions = null;
    }
  }
  try {
    return regions?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** A place's card title: its name, then its country's name unless the name already says it
 * ("Stuttgart, Germany"; "McCall, Idaho, United States"). Never the codes. */
export function placeTitle(p: LocationProfile): string {
  const name = p.name || p.id;
  const country = countryName(p.country);
  return name.toLowerCase().includes(country.toLowerCase()) ? name : `${name}, ${country}`;
}
