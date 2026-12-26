import type { HealthPhase, PersonHealthCosts, PersonPlan, Scenario } from "./api";

/** Out-of-pocket medical is entered one of two ways. The mode is derived from the saved data, never
 * stored: any out-of-pocket entry for a person in the plan means "person", else "household". */
export type OopMode = "household" | "person";

export type Owner = "taxpayer" | "spouse";

export const PHASE_ORDER: HealthPhase[] = ["working", "before_65", "age_65_plus"];

export const PHASE_TITLE: Record<HealthPhase, string> = {
  working: "While working",
  before_65: "Retired before 65",
  age_65_plus: "65 and over",
};

const blank = (v: string | null | undefined) => v == null || v === "";
const num = (v: string | null | undefined) => (blank(v) ? 0 : Number(v));

/** The people in the plan. A removed spouse's stored entries are kept but never read, as in the
 * engine (it only reads people who are alive in the plan). */
export function planOwners(s: Scenario): Owner[] {
  return s.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
}

export function costsOf(s: Scenario): PersonHealthCosts[] {
  const owners = planOwners(s);
  return (s.health?.costs ?? []).filter((c) => (owners as string[]).includes(c.person));
}

/** True when anyone in the plan has an out-of-pocket entry (the engine's per-year either/or switch). */
export function hasPersonEntries(s: Scenario): boolean {
  return costsOf(s).some((c) => PHASE_ORDER.some((p) => !blank(c[p]?.out_of_pocket_annual)));
}

export function oopMode(s: Scenario): OopMode {
  return hasPersonEntries(s) ? "person" : "household";
}

export function householdAmount(s: Scenario): number {
  return num(s.spending.medical_annual);
}

/** Whether the person is still working in the plan's first year (the engine's work fraction is > 0). */
function worksAtStart(p: PersonPlan, startYear: number): boolean {
  if (!(Number(p.wages) > 0)) return false;
  const ret = p.retirement_date ? Number(p.retirement_date.slice(0, 4)) : null;
  return ret === null || startYear <= ret;
}

/** The phase a person is in during the plan's first year. */
export function startPhase(s: Scenario, o: Owner): HealthPhase {
  const p = o === "taxpayer" ? s.taxpayer : s.spouse;
  if (!p) return "before_65";
  if (worksAtStart(p, s.start_year)) return "working";
  return s.start_year - Number(p.birth_date.slice(0, 4)) >= 65 ? "age_65_plus" : "before_65";
}

/** The phases a person passes through between the plan's start and end. */
export function phasesReached(s: Scenario, o: Owner): HealthPhase[] {
  const p = o === "taxpayer" ? s.taxpayer : s.spouse;
  if (!p) return PHASE_ORDER;
  const born = Number(p.birth_date.slice(0, 4));
  const end = s.end_year ?? born + p.life_expectancy;
  const first = startPhase(s, o);
  const out = new Set<HealthPhase>([first]);
  if (first === "working") {
    const ret = p.retirement_date ? Number(p.retirement_date.slice(0, 4)) : null;
    if (ret !== null && ret <= end) {
      out.add(ret - born >= 65 ? "age_65_plus" : "before_65");
    }
  }
  if (first !== "age_65_plus") {
    if (end - born >= 65) out.add("age_65_plus");
  }
  // A person who retires before 65 and lives past 65 passes through both retired phases.
  if (out.has("working") && out.has("age_65_plus")) {
    const ret = p.retirement_date ? Number(p.retirement_date.slice(0, 4)) : null;
    if (ret !== null && ret - born < 65) out.add("before_65");
  }
  return PHASE_ORDER.filter((x) => out.has(x));
}

/** What the household's out-of-pocket is today (the first year): each person's first-phase amount in
 * person mode, the household figure otherwise. */
export function oopToday(s: Scenario): number {
  if (!hasPersonEntries(s)) return householdAmount(s);
  const costs = costsOf(s);
  return planOwners(s).reduce(
    (n, o) =>
      n + num(costs.find((c) => c.person === o)?.[startPhase(s, o)]?.out_of_pocket_annual ?? null),
    0,
  );
}

/** The out-of-pocket the HSA-while-working cap is measured against, by the engine's either/or rule:
 * the sum of the "while working" entries when anyone has one, else the household figure. */
export function workingMedical(s: Scenario): number {
  const costs = costsOf(s);
  const entered = costs.filter((c) => !blank(c.working?.out_of_pocket_annual));
  if (entered.length === 0) return householdAmount(s);
  return entered.reduce((n, c) => n + num(c.working?.out_of_pocket_annual), 0);
}

/** `costs` with every out-of-pocket entry removed; premiums stay. */
export function withoutOop(costs: PersonHealthCosts[]): PersonHealthCosts[] {
  return costs.map((c) => {
    const next: PersonHealthCosts = { person: c.person };
    for (const p of PHASE_ORDER) {
      const phase = c[p];
      if (phase) next[p] = { ...phase, out_of_pocket_annual: null };
    }
    return next;
  });
}

/** A proposed split of the household amount: the amount divided by the people in the plan, repeated
 * in every phase each person reaches. Entries of a removed spouse and all premiums are kept. */
export function proposedSplit(s: Scenario): PersonHealthCosts[] {
  const owners = planOwners(s);
  const total = householdAmount(s);
  const existing = s.health?.costs ?? [];
  const out: PersonHealthCosts[] = [];
  for (const c of existing) if (!(owners as string[]).includes(c.person)) out.push(c);
  for (const o of owners) {
    const base = existing.find((c) => c.person === o) ?? { person: o };
    const next: PersonHealthCosts = { ...base };
    const share = Math.round((total / owners.length) * 100) / 100;
    for (const p of phasesReached(s, o)) {
      next[p] = { ...base[p], out_of_pocket_annual: String(share) };
    }
    out.push(next);
  }
  return out;
}

/** The health patch for a plan that loses its spouse. The engine rejects coverage or costs for a
 * person who is not in the household, so the spouse's are dropped with them (as their accounts are). */
export function healthWithoutSpouse(s: Scenario): Partial<Scenario> {
  if (!s.health) return {};
  return {
    health: {
      ...s.health,
      coverage: s.health.coverage.filter((c) => c.person !== "spouse"),
      costs: (s.health.costs ?? []).filter((c) => c.person !== "spouse"),
    },
  };
}
