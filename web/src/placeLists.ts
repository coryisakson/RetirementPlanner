import lists from "./data/placeLists.json";
import { countryName } from "./placeLabels";

const CURRENCIES = lists.currencies as Record<string, string | null>;
const REGIONS = lists.regions as unknown as Record<string, [string, string][]>;

/** Every country code, sorted by its name in words. */
export function countries(): { code: string; name: string }[] {
  return Object.keys(CURRENCIES)
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The country's usual currency (an editable default); null when there is none. */
export function currencyOf(country: string): string | null {
  return CURRENCIES[country.toUpperCase()] ?? null;
}

/** The first-level regions offered as a list ([value stored, name shown]); empty: type it. */
export function regionsOf(country: string): [string, string][] {
  return REGIONS[country.toUpperCase()] ?? [];
}

/** A region's name in words ("ID" in the US -> "Idaho"); the text itself when not listed. */
export function regionName(country: string, region: string): string {
  return regionsOf(country).find(([v]) => v === region)?.[1] ?? region;
}
