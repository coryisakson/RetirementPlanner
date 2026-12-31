import type { Scenario } from "./api";

export const DRAFT_KEY = "rp.wizard.draft";
export const STEP_KEY = "rp.wizard.step";
export const STAMP_KEY = "rp.wizard.stamp";

/** The guided new plan's steps (the server keeps the step index of an unfinished one). */
export const WIZARD_STEPS = [
  { id: "household", title: "About you" },
  { id: "accounts", title: "Your savings" },
  { id: "income", title: "Income and Social Security" },
  { id: "spending", title: "Your spending" },
  { id: "assumptions", title: "Markets" },
  { id: "review", title: "Review and create" },
] as const;

/** "Delete this unfinished plan?": Cancel in the wizard and Delete on the home card. */
export const DELETE_UNFINISHED = "Delete this unfinished plan?";

/** A scenario with nothing entered about the household (UX I-S2, owner decision D1): the person
 * starts empty (no name, birth date, retirement date, wages or Social Security), and accounts,
 * spouse, heirs, health coverage, one-off items, properties, places, mortgage and home are
 * cleared. Only the plan-until age, spending, assumptions and strategy defaults come from the
 * sample, and Review lists each one still at its starting value. */
export function blankDraft(sample: Scenario): Scenario {
  const clone = JSON.parse(JSON.stringify(sample)) as Scenario;
  return {
    ...clone,
    // Never the sample's own name: a fresh draft is the user's plan.
    name: "My plan",
    filing_status: "single",
    taxpayer: {
      name: "",
      birth_date: "",
      retirement_date: null,
      wages: "0.00",
      life_expectancy: clone.taxpayer.life_expectancy,
      social_security: null,
    },
    spouse: null,
    // No coverage rows: the engine derives each year's coverage from the dates entered
    // (employer while working, Medicare from 65); Review says when years before 65 are open.
    health: clone.health ? { ...clone.health, coverage: [] } : clone.health,
    // No heirs and no beneficiary choices (they named the sample's people and accounts).
    estate: clone.estate ? { ...clone.estate, heirs: [], designations: [] } : clone.estate,
    accounts: [],
    spending: { ...clone.spending, one_off: [] },
    properties: [],
    // No place until step 1 asks: the library keeps the seeds, and a new plan never holds (or
    // compares) places the user did not choose.
    location: null,
    locations: [],
    location_timeline: [],
    domicile_state_id: null,
    mortgage: null,
    home: null,
    never_claim_social_security: false,
    ss_claim_early_reinvest: false,
  };
}

/** Run a sessionStorage action; when storage is full, blocked or missing, give `fallback`. */
function safe<T>(action: () => T, fallback: T): T {
  try {
    return action();
  } catch {
    return fallback;
  }
}

export const loadDraft = (): Scenario | null =>
  safe(() => {
    const raw = window.sessionStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as Scenario) : null;
  }, null);

/** A failed save is dropped: the draft stays in memory only. */
export const saveDraft = (draft: Scenario, step: number): void =>
  safe(() => {
    window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    window.sessionStorage.setItem(STEP_KEY, String(step));
  }, undefined);

export const loadStep = (): number =>
  safe(() => {
    const n = Number(window.sessionStorage.getItem(STEP_KEY));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }, 0);

/** The `updated_at` of the server copy this browser's draft was last in step with ("" when it saw
 * none), so a reopened old tab writes over that copy only. */
export const loadStamp = (): string | null =>
  safe(() => window.sessionStorage.getItem(STAMP_KEY) || null, null);

export const saveStamp = (stamp: string | null): void =>
  safe(() => {
    if (stamp) window.sessionStorage.setItem(STAMP_KEY, stamp);
    else window.sessionStorage.removeItem(STAMP_KEY);
  }, undefined);

export const clearDraft = (): void =>
  safe(() => {
    window.sessionStorage.removeItem(DRAFT_KEY);
    window.sessionStorage.removeItem(STEP_KEY);
    window.sessionStorage.removeItem(STAMP_KEY);
  }, undefined);
