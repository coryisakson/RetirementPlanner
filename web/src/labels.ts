/** Plain-English labels for engine codes. Unknown values humanize instead of crashing. */

/** People by owner id ("taxpayer", "spouse"), by the names entered; "Taxpayer" / "Spouse" only
 * for a blank name. Results and inputs name people, never their roles. */
export function personNames(s: {
  taxpayer: { name?: string };
  spouse?: { name?: string } | null;
}): Record<string, string> {
  const out: Record<string, string> = { taxpayer: s.taxpayer.name || "Taxpayer" };
  if (s.spouse) out.spouse = s.spouse.name || "Spouse";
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
export const capLabel = (fplPct: number) => `${fplPct}% cap`;

export const humanize = (s: string) => s.replaceAll("_", " ");
export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const treatmentLabel = (t: string) => lookup(TREATMENT_LABELS, t) ?? humanize(t);
export const purposeLabel = (p: string) => lookup(PURPOSE_LABELS, p) ?? humanize(p);
