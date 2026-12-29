import type { Scenario } from "./api";

export const DRAFT_KEY = "rp.wizard.draft";
export const STEP_KEY = "rp.wizard.step";

/** A scenario with nothing entered about the household, built from the sample so every required
 * field is valid: accounts, spouse, one-off items, properties, the location timeline, mortgage
 * and home are cleared, and only the plan's own place is kept; the sample's taxpayer,
 * assumptions and strategy defaults are kept. */
export function blankDraft(sample: Scenario): Scenario {
  const clone = JSON.parse(JSON.stringify(sample)) as Scenario;
  return {
    ...clone,
    // Never the sample's own name: a fresh draft is the user's plan.
    name: "My plan",
    filing_status: "single",
    spouse: null,
    // Drop anything that names the spouse; the server rejects references to a person not in the household.
    health: clone.health
      ? { ...clone.health, coverage: clone.health.coverage.filter((c) => c.person !== "spouse") }
      : clone.health,
    accounts: [],
    spending: { ...clone.spending, one_off: [] },
    properties: [],
    // Only the plan's own place: the sample's other places stay in the library, so a new plan
    // never offers (or compares) places the user did not choose.
    locations: (clone.locations ?? []).filter((p) => p.id === clone.location?.id),
    location_timeline: [],
    mortgage: null,
    home: null,
    never_claim_social_security: false,
    ss_claim_early_reinvest: false,
  };
}

export function loadDraft(): Scenario | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as Scenario) : null;
  } catch {
    return null;
  }
}

export function saveDraft(draft: Scenario, step: number): void {
  try {
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    window.sessionStorage.setItem(STEP_KEY, String(step));
  } catch {
    /* storage full or blocked: the draft stays in memory only */
  }
}

export function loadStep(): number {
  try {
    const n = Number(window.sessionStorage.getItem(STEP_KEY));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function clearDraft(): void {
  try {
    window.sessionStorage.removeItem(DRAFT_KEY);
    window.sessionStorage.removeItem(STEP_KEY);
  } catch {
    /* nothing stored */
  }
}
