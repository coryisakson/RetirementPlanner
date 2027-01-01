/** Plain-English labels for engine codes. Unknown values humanize instead of crashing. */
import { money } from "./format";

/** People by owner id ("taxpayer", "spouse"), by the names entered; "You" / "Your spouse" only
 * for a blank name. Results and inputs name people, never their roles. */
export function personNames(s: {
  taxpayer: { name?: string | null };
  spouse?: { name?: string | null } | null;
}): Record<string, string> {
  const out: Record<string, string> = { taxpayer: s.taxpayer.name?.trim() || "You" };
  if (s.spouse) out.spouse = s.spouse.name?.trim() || "Your spouse";
  return out;
}

/** An owner id as a person's name, from `personNames`; an unknown id is shown as it is. */
export function personName(names: Record<string, string> | undefined, owner: string): string {
  return (names && Object.hasOwn(names, owner) ? names[owner] : undefined) || owner;
}

// Own-property lookup so odd strings like "constructor" never hit Object.prototype.
const lookup = (map: Record<string, string>, key: string) =>
  Object.hasOwn(map, key) ? map[key] : undefined;

export const KIND_LABELS: Record<string, string> = {
  cash: "Cash",
  taxable: "Brokerage (taxable)",
  traditional_ira: "Traditional IRA",
  roth_ira: "Roth IRA",
  employer_plan: "401(k) / 403(b) / 457(b)",
  hsa: "HSA",
  alternative: "Alternative holdings",
};

/** Health coverage kinds, as the Health tab's select and the Plan summary name them. */
export const COVERAGE_LABELS: Record<string, string> = {
  employer: "Employer plan",
  aca: "ACA marketplace",
  medicare: "Medicare",
  other: "Other / none",
};

/** Engine TaxTreatment (accounts/withdrawals.py). */
export const TREATMENT_LABELS: Record<string, string> = {
  ordinary: "Ordinary income",
  qualified_roth: "Qualified Roth (tax-free)",
  nonqualified_roth: "Nonqualified Roth",
  basis: "Basis (tax-free)",
  capital_gain: "Capital gains",
  collectible_gain: "Collectibles gain (28% cap)",
  hsa_medical: "HSA medical (tax-free)",
};

/** Engine Purpose (accounts/withdrawals.py). */
export const PURPOSE_LABELS: Record<string, string> = {
  conversion: "Conversion (Roth)",
  rmd: "RMD",
  qcd: "Charitable transfer (QCD)",
  sepp: "72(t) SEPP payment",
  medical: "Medical expenses",
  spending: "Spending",
  strategy: "Strategy withdrawal",
};

/** The ACA MAGI cap choices on the strategy panel; 250 is the CSR line, 400 the subsidy cliff. */
export const CAP_PRESETS: [number, string][] = [
  [400, "400% of the poverty line (subsidy cliff)"],
  [250, "250% of the poverty line (cost-sharing line)"],
];

/**
 * IRMAA tiers, numbered one way everywhere: tier 0 pays no surcharge, tier 1 is the first
 * surcharge. A limit "under tier N" (the engine's `irmaa_tier`, 1-5) therefore allows surcharge
 * tiers up to N − 1. Help keeps the technical name (IRMAA).
 */
export function irmaaLimitLabel(underTier: number): string {
  return underTier <= 1
    ? "No Medicare surcharge"
    : `Up to Medicare surcharge tier ${underTier - 1}`;
}

/** "Social Security taxed at up to 85% (adjusted base)" and the other engine threshold labels,
 * in plain words. The engine's labels stay the technical names (shown under Show the math). */
const THRESHOLD_PATTERNS: [RegExp, (...g: string[]) => string][] = [
  [
    /^IRMAA tier (\d+) -> \d+ \(\w+, premiums (\d{4})\)$/,
    (tier, year) =>
      tier === "0"
        ? `Medicare surcharge starts (sets ${year} premiums)`
        : `Medicare surcharge tier ${Number(tier) + 1} starts (sets ${year} premiums)`,
  ],
  [
    /^IRMAA top tier \(\w+, premiums (\d{4})\)$/,
    (year) => `Top Medicare surcharge tier (sets ${year} premiums)`,
  ],
  [/^ACA (\d+)% FPL subsidy cliff$/, (pct) => `ACA subsidy limit (${pct}% of poverty line)`],
  [
    /^ACA cap: (\d+)% FPL(.*)$/,
    (pct, rest) => `Your ACA income limit (${pct}% of poverty line${rest})`,
  ],
  [
    /^ACA Silver: .* at (\d+)% FPL$/,
    (pct) => `ACA extra cost-sharing help ends (${pct}% of poverty line)`,
  ],
  [/^Medicaid adult group (\d+)% FPL$/, (pct) => `Medicaid income limit (${pct}% of poverty line)`],
  [
    /^Tax-free zone: standard \+ senior deduction$/,
    () => "Income you can have tax-free (your deductions)",
  ],
];

export function thresholdLabel(label: string): string {
  for (const [re, f] of THRESHOLD_PATTERNS) {
    const g = re.exec(label);
    if (g) return f(...g.slice(1));
  }
  return label;
}

/** The engine's "ACA MAGI" / "IRMAA MAGI" measure names as the income each test uses. */
export function measureLabel(measure: string): string {
  const g = /^(.+) MAGI$/.exec(measure);
  if (!g) return measure;
  const test = {
    ACA: "ACA",
    IRMAA: "Medicare surcharge",
    Medicaid: "Medicaid",
    "ACA Silver": "ACA",
  }[g[1]];
  return `Income for the ${test ?? g[1]} test`;
}

/** "$39,113 left" or "$76,530 over": room under a line without a minus sign that reads as an
 * error. */
export function roomText(distance: number): string {
  return distance < 0 ? `${money(-distance)} over` : `${money(distance)} left`;
}

/** Server text without repository paths ("licence CC BY-NC-SA 4.0 (data/historical/SOURCE.md)"
 * loses the parenthesis). */
export const withoutRepoPaths = (s: string) => s.replace(/ \((?:data|rules|docs)\/[^)\s]*\)/g, "");

/** Engine text with ASCII arrows ("a -> b") shown with a real arrow. */
export const arrows = (s: string) => s.replaceAll(" -> ", " → ");

export const humanize = (s: string) => s.replaceAll("_", " ");
export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "claim_age" -> "Claim age". */
export const words = (s: string) => capitalize(humanize(s));
export const treatmentLabel = (t: string) => lookup(TREATMENT_LABELS, t) ?? humanize(t);
export const purposeLabel = (p: string) => lookup(PURPOSE_LABELS, p) ?? humanize(p);
