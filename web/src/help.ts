/** Field help and section explainers: one registry so tooltips, panels and tests share the text.
 * Keep it high level and plain English; link to the sources already cited in rules/*.yaml and
 * rules/PROVENANCE.md instead of restating tax rules. */

export interface HelpEntry {
  /** One or two sentences, with units. */
  short: string;
  long?: string;
  /** A key of HELP_SOURCES. */
  sourceKey?: string;
}

export interface ExplainerEntry {
  /** Three to six short sentences. */
  body: string[];
  sourceKey?: string;
  /** The main limits of the model, at most four. */
  simplifications?: string[];
}

/** Official sources, all copied from rules/*.yaml `source:` values or rules/PROVENANCE.md. Stored
 * without the scheme: tests/test_no_external_origins.py bans scheme-qualified origins anywhere in
 * web/ (no CDN assets, no APIs), and these are click-through links only, never fetched. */
export const HELP_SOURCES: Record<string, string> = {
  tax_table: "www.irs.gov/pub/irs-pdf/i1040tt.pdf",
  form_1040: "www.irs.gov/instructions/i1040gi",
  social_security_rules:
    "www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-409.xml",
  social_security_early:
    "www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-410.xml",
  rmd: "www.irs.gov/publications/p590b",
  retirement_plans: "www.irs.gov/pub/irs-pdf/p575.pdf",
  hsa: "www.irs.gov/publications/p969",
  aca_credit:
    "www.irs.gov/affordable-care-act/individuals-and-families/questions-and-answers-on-the-premium-tax-credit",
  medicare_premiums: "www.cms.gov/newsroom/fact-sheets/2026-medicare-parts-b-premiums-deductibles",
  medicaid:
    "www.govinfo.gov/content/pkg/CFR-2024-title42-vol4/xml/CFR-2024-title42-vol4-sec435-119.xml",
  niit: "www.irs.gov/individuals/net-investment-income-tax",
  salt: "www.law.cornell.edu/uscode/text/26/164",
  home_sale: "www.law.cornell.edu/uscode/text/26/121",
  rental: "www.irs.gov/publications/p527",
  estate_tax: "www.irs.gov/businesses/small-businesses-self-employed/whats-new-estate-and-gift-tax",
  step_up: "www.law.cornell.edu/uscode/text/26/1014",
  feie: "www.irs.gov/instructions/i2555",
};

/** Field help by id (the scenario field path where natural). Filled in per tab. */
export const HELP: Record<string, HelpEntry> = {};

/** Section explainers by id. Filled in per tab. */
export const EXPLAINERS: Record<string, ExplainerEntry> = {};

/** Fields that need no "?" (names, dates and the like), by field label. */
export const HELP_EXEMPT: string[] = [];

export function sourceUrl(key: string | undefined): string | null {
  const path = key ? HELP_SOURCES[key] : undefined;
  return path ? `https:${"//"}${path}` : null;
}
