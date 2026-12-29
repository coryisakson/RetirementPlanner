import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  listLocations,
  type CoveragePeriod,
  type HealthEstimate,
  type HealthPhase,
  type LocationEntry,
  type LocationProfile,
  type PersonHealthCosts,
  type PhaseHealthCosts,
  type Scenario,
} from "./api";
import { MoneyInput } from "./FormFields";
import { SPENDING_NOTE } from "./help";
import { personNames } from "./labels";
import {
  PHASE_ORDER,
  PHASE_TITLE,
  householdAmount,
  oopMode,
  oopToday,
  phasesReached,
  planOwners,
  proposedSplit,
  startPhase,
  withoutOop,
  type Owner,
} from "./medical";

/** The first plan schema that charges health premiums to cash; older plans see the notice. */
export const HEALTH_PREMIUMS_SCHEMA = 26;

/** Element id of the Health costs area, so other panels can link to it. */
export const HEALTH_COSTS_ID = "health-costs";

/** Element id of the out-of-pocket medical section, where the HSA field sends you. */
export const OOP_MEDICAL_ID = "oop-medical";

/** Element id of the Health coverage card, where ACA plans are entered. */
export const HEALTH_COVERAGE_ID = "health-coverage";

/** Element id of the near-cliff warning margin field, where the Taxes and cliffs tab sends you. */
export const NEAR_CLIFF_MARGIN_ID = "near-cliff-margin";

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const blank = (v: string | null | undefined) => v == null || v === "";
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The premium row for each phase: its field label, and the hint under the field. */
const PREMIUM_ROWS: {
  phase: HealthPhase;
  label: string;
  help: string;
  hint: string;
}[] = [
  {
    phase: "working",
    label: "Employee share of employer premium",
    help: "health.costs.working.premium",
    hint: 'Counted only in years the person is on "Employer plan".',
  },
  {
    phase: "before_65",
    label: "Other premium: retiree, COBRA or dental (not ACA)",
    help: "health.costs.before_65.premium",
    hint: "An ACA plan is entered under Health coverage, not here.",
  },
  {
    phase: "age_65_plus",
    label: "Medigap and Part D premium",
    help: "health.costs.age_65_plus.premium",
    hint: "Part B and IRMAA are calculated for you.",
  },
];

function entryOf(costs: PersonHealthCosts[], person: Owner): PersonHealthCosts {
  return costs.find((c) => c.person === person) ?? { person };
}

/** `costs` with one person's entry replaced (kept in place, appended when new). */
function withEntry(costs: PersonHealthCosts[], c: PersonHealthCosts): PersonHealthCosts[] {
  return costs.some((x) => x.person === c.person)
    ? costs.map((x) => (x.person === c.person ? c : x))
    : [...costs, c];
}

function setPhase(c: PersonHealthCosts, phase: HealthPhase, patch: PhaseHealthCosts) {
  return { ...c, [phase]: { ...c[phase], ...patch } };
}

/** The plan's locations that offer estimates. A plan keeps its own copy of each profile, so one
 * saved before estimates shipped takes them from the library's current copy. */
function estimatesFor(scenario: Scenario, library: LocationEntry[]) {
  const seen = new Set<string>();
  const out: { place: LocationProfile; estimates: HealthEstimate[] }[] = [];
  for (const p of [scenario.location, ...(scenario.locations ?? [])]) {
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    const estimates = p.health?.estimates?.length
      ? p.health.estimates
      : library.find((l) => l.profile.id === p.id)?.profile.health?.estimates;
    if (estimates?.length) out.push({ place: p, estimates });
  }
  return out;
}

/** An estimate's amount in dollars: its own currency at the plan's FX rate; null when the plan has
 * no rate for that currency. */
function inDollars(scenario: Scenario, e: HealthEstimate, amount: string | null | undefined) {
  if (amount == null || amount === "") return null;
  if (e.currency === "USD") return amount;
  const rate = scenario.assumptions.fx?.[e.currency];
  return rate ? String(Math.round(Number(amount) * Number(rate))) : null;
}

type CostField = "out_of_pocket_annual" | "premium_annual";

/** One control that fills blank cells of one kind from a location's estimate. It never replaces a
 * typed value, asks for an FX rate when one is missing, and keeps the source link and date. */
function EstimateFill({
  scenario,
  library,
  costs,
  field,
  onChange,
}: {
  scenario: Scenario;
  library: LocationEntry[];
  costs: PersonHealthCosts[];
  field: CostField;
  onChange: (c: PersonHealthCosts[]) => void;
}) {
  const offers = estimatesFor(scenario, library);
  const [pick, setPick] = useState("");
  const [note, setNote] = useState<{ text: string; sources: string[] } | null>(null);
  if (offers.length === 0) return null;
  const chosen = offers.find((o) => o.place.id === pick) ?? offers[0];
  const amountOf = (e: HealthEstimate) =>
    field === "premium_annual" ? e.premium : e.out_of_pocket;
  const fill = () => {
    const { place, estimates } = chosen;
    const noRate = estimates.find(
      (e) => e.currency !== "USD" && !scenario.assumptions.fx?.[e.currency] && amountOf(e),
    );
    if (noRate) {
      setNote({
        text: `Enter a ${noRate.currency} to USD rate under Locations first.`,
        sources: [],
      });
      return;
    }
    let next = costs;
    let filled = 0;
    const used: HealthEstimate[] = [];
    for (const o of planOwners(scenario)) {
      const entry = entryOf(next, o);
      let changed = entry;
      for (const phase of phasesReached(scenario, o)) {
        const e = estimates.find((x) => x.phase === phase);
        const amount =
          e && blank(entry[phase]?.[field]) ? inDollars(scenario, e, amountOf(e)) : null;
        if (e && amount !== null) {
          changed = setPhase(changed, phase, { [field]: amount });
          filled += 1;
          if (!used.includes(e)) used.push(e);
        }
      }
      if (changed !== entry) next = withEntry(next, changed);
    }
    const name = place.name || place.id;
    if (filled === 0) {
      setNote({
        text: `Nothing to fill: ${name} has no estimate for the blank cells.`,
        sources: [],
      });
      return;
    }
    onChange(next);
    setNote({
      text: `Filled ${filled} blank${filled === 1 ? "" : "s"} from ${name} (${used[0].source}, as of ${used[0].as_of}).`,
      sources: [...new Set(used.map((e) => e.source))],
    });
  };
  return (
    <div className="estimate-fill">
      <label>
        <span>Fill blank cells from a location estimate:</span>{" "}
        <select value={chosen.place.id} onChange={(e) => setPick(e.target.value)}>
          {offers.map((o) => (
            <option key={o.place.id} value={o.place.id}>
              {o.place.name || o.place.id}
            </option>
          ))}
        </select>
      </label>{" "}
      <button type="button" className="secondary" onClick={fill}>
        Fill
      </button>
      <p className="muted small" role="status">
        {note?.text}
        {note?.sources.map((src) => (
          <span key={src}>
            {" "}
            <a href={src} target="_blank" rel="noopener noreferrer">
              Source
            </a>
          </span>
        ))}
      </p>
    </div>
  );
}

/** The out-of-pocket grid: one block per person, the phases stacked in it. A blank cell counts as 0. */
function OopGrid({
  scenario,
  costs,
  people,
  onChange,
}: {
  scenario: Scenario;
  costs: PersonHealthCosts[];
  people: [Owner, string][];
  onChange: (c: PersonHealthCosts[]) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const hidden = people.some(([o]) => phasesReached(scenario, o).length < PHASE_ORDER.length);
  return (
    <>
      <div className="oop-grid">
        {people.map(([owner, name]) => {
          const reached = phasesReached(scenario, owner);
          const entry = entryOf(costs, owner);
          return (
            <div key={owner} className="oop-person" role="group" aria-label={name}>
              {people.length > 1 && <h4>{name}</h4>}
              {PHASE_ORDER.filter(
                (p) => showAll || reached.includes(p) || !blank(entry[p]?.out_of_pocket_annual),
              ).map((phase) => (
                <div key={phase} className="oop-cell">
                  <span className="oop-phase" aria-hidden="true">
                    {PHASE_TITLE[phase]}
                  </span>
                  <MoneyInput
                    label={`${people.length > 1 ? `${name}, ${lower(PHASE_TITLE[phase])}` : PHASE_TITLE[phase]}: out-of-pocket per year (today's $)`}
                    help="health.costs.out_of_pocket"
                    per="yr"
                    nullable
                    placeholder="0"
                    value={entry[phase]?.out_of_pocket_annual ?? ""}
                    onChange={(v) =>
                      onChange(
                        withEntry(
                          costs,
                          setPhase(entry, phase, { out_of_pocket_annual: v === "" ? null : v }),
                        ),
                      )
                    }
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {hidden && (
        <p className="small">
          <button type="button" className="link" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Hide other phases" : "Show other phases"}
          </button>
        </p>
      )}
    </>
  );
}

/** The out-of-pocket section: one amount for the household, or a grid by person and phase. The
 * mode is read from the saved data; switching never loses a value without a confirmation. */
function OutOfPocketSection({
  scenario,
  set,
  people,
  library,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
  people: [Owner, string][];
  library: LocationEntry[];
}) {
  const health = scenario.health ?? { coverage: [], prior_magi: {}, near_cliff_margin: "5000" };
  // A proposal is not saved: it lives here until Apply, and Cancel drops it.
  const [draft, setDraft] = useState<PersonHealthCosts[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const mode = draft ? "person" : oopMode(scenario);
  const household = householdAmount(scenario);
  const today = oopToday(scenario);
  const setCosts = (costs: PersonHealthCosts[]) => set({ health: { ...health, costs } });
  const shownCosts = draft ?? health.costs ?? [];
  const edit = (c: PersonHealthCosts[]) => (draft ? setDraft(c) : setCosts(c));
  const kept = household > 0 ? household : today;
  const switchToHousehold = () => {
    // The household field takes the current household figure, or the per-person sum when it is 0.
    set({
      health: { ...health, costs: withoutOop(health.costs ?? []) },
      spending: { ...scenario.spending, medical_annual: String(kept) },
    });
    setConfirm(false);
  };
  const draftTotal = (d: PersonHealthCosts[]) =>
    people.reduce(
      (n, [o]) => n + Number(entryOf(d, o)[startPhase(scenario, o)]?.out_of_pocket_annual || 0),
      0,
    );
  const conflict = !draft && mode === "person" && household > 0;
  const choice = (label: string, checked: boolean, onSelect: () => void) => (
    <label className="radio">
      <input type="radio" name="oop-mode" checked={checked} onChange={onSelect} /> {label}
    </label>
  );
  return (
    <section id={OOP_MEDICAL_ID} className="oop-section" aria-label="Out-of-pocket medical">
      <h3>Out-of-pocket medical</h3>
      <p className="muted">
        Deductibles, copays, prescriptions, dental and vision. Not premiums. Today&apos;s dollars,
        rising with health inflation (general inflation when that is blank); flat when spending is
        not indexed.
      </p>
      <div role="radiogroup" aria-label="How to enter out-of-pocket medical" className="oop-mode">
        {choice("One amount for the household", mode === "household", () => {
          if (draft) setDraft(null);
          else if (mode === "person") setConfirm(true);
        })}
        {choice("By person and phase", mode === "person", () => {
          if (mode === "household") setDraft(proposedSplit(scenario));
        })}
      </div>
      {mode === "household" ? (
        <MoneyInput
          label="Household out-of-pocket medical per year (today's $)"
          help="health.medical"
          per="yr"
          value={scenario.spending.medical_annual ?? "0"}
          onChange={(v) => set({ spending: { ...scenario.spending, medical_annual: v } })}
        />
      ) : (
        <>
          {draft && (
            <div className="notice oop-proposal" role="note">
              <p>
                Proposed from your household figure of {usd(household)}. Review, then Apply. After
                one of you dies, only the survivor&apos;s amount counts.
              </p>
              <button
                type="button"
                onClick={() => {
                  setCosts(draft);
                  setDraft(null);
                }}
              >
                Apply
              </button>{" "}
              <button type="button" className="secondary" onClick={() => setDraft(null)}>
                Cancel
              </button>
            </div>
          )}
          {conflict && (
            <div className="notice oop-conflict" role="note">
              <p>
                Your household figure of {usd(household)} is not used because you entered amounts by
                person.
              </p>
              <button
                type="button"
                className="secondary"
                onClick={() => set({ spending: { ...scenario.spending, medical_annual: "0" } })}
              >
                Remove it
              </button>{" "}
              <button type="button" className="secondary" onClick={() => setConfirm(true)}>
                Use it instead
              </button>
            </div>
          )}
          <OopGrid scenario={scenario} costs={shownCosts} people={people} onChange={edit} />
          <p className="muted small" data-testid="oop-total">
            Household total today: {usd(draft ? draftTotal(draft) : today)}. Blank counts as 0. A
            person with no amount adds nothing in that phase.
          </p>
          <EstimateFill
            scenario={scenario}
            library={library}
            costs={shownCosts}
            field="out_of_pocket_annual"
            onChange={edit}
          />
        </>
      )}
      {confirm && (
        <div
          className="notice oop-confirm"
          role="alertdialog"
          aria-label="Switch to one household amount"
        >
          <p>
            Per-person amounts ({usd(today)} a year today) will be removed and the household amount
            of {usd(kept)} used for every year.
          </p>
          <button type="button" onClick={switchToHousehold}>
            Switch
          </button>{" "}
          <button type="button" className="secondary" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}

/** An ACA period as "2031-2033" (or "2031 on" when open-ended), for the pointer line. */
function acaYears(c: CoveragePeriod) {
  return c.end_year ? `${c.start_year}-${c.end_year}` : `${c.start_year} on`;
}

/** Premiums the planner does not calculate: the same shape as the out-of-pocket grid. */
function PremiumsSection({
  scenario,
  set,
  people,
  library,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
  people: [Owner, string][];
  library: LocationEntry[];
}) {
  const health = scenario.health ?? { coverage: [], prior_magi: {}, near_cliff_margin: "5000" };
  const costs = health.costs ?? [];
  const setCosts = (c: PersonHealthCosts[]) => set({ health: { ...health, costs: c } });
  return (
    <section className="premiums-section" aria-label="Other premiums">
      <h3>Other premiums</h3>
      <p className="muted small">
        The planner already calculates ACA premiums (from Health coverage above), Medicare Part B
        and IRMAA. Enter only premiums it does not calculate.
      </p>
      <div className="oop-grid">
        {people.map(([owner, name]) => {
          const entry = entryOf(costs, owner);
          const aca = health.coverage.filter((c) => c.person === owner && c.kind === "aca");
          const reached = phasesReached(scenario, owner);
          return (
            <div key={owner} className="oop-person" role="group" aria-label={`${name}, premiums`}>
              {people.length > 1 && <h4>{name}</h4>}
              {PREMIUM_ROWS.map((row) => (
                <div key={row.phase} className="oop-cell">
                  <MoneyInput
                    label={`${people.length > 1 ? `${name}: ` : ""}${row.label}`}
                    help={row.help}
                    per="yr"
                    nullable
                    placeholder="not entered"
                    value={entry[row.phase]?.premium_annual ?? ""}
                    onChange={(v) =>
                      setCosts(
                        withEntry(
                          costs,
                          setPhase(entry, row.phase, { premium_annual: v === "" ? null : v }),
                        ),
                      )
                    }
                  />
                  {/* The engine lists a blank premium in a phase the person is in as not
                      entered (health_not_entered); say so where it is typed. */}
                  {blank(entry[row.phase]?.premium_annual) && reached.includes(row.phase) && (
                    <span className="small not-entered">Not entered, counted as $0.</span>
                  )}
                  <span className="muted small">{row.hint}</span>
                  {row.phase === "before_65" &&
                    aca.map((c, i) => (
                      <span key={i} className="muted small">
                        ACA marketplace {acaYears(c)} is set under{" "}
                        <a
                          href={`#${HEALTH_COVERAGE_ID}`}
                          onClick={(e) => {
                            e.preventDefault();
                            document
                              .getElementById(HEALTH_COVERAGE_ID)
                              ?.scrollIntoView?.({ block: "start" });
                          }}
                        >
                          Health coverage
                        </a>{" "}
                        (benchmark {usd(Number(c.slcsp_annual ?? 0))})
                      </span>
                    ))}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <EstimateFill
        scenario={scenario}
        library={library}
        costs={costs}
        field="premium_annual"
        onChange={setCosts}
      />
    </section>
  );
}

/** The "Health costs" area: out-of-pocket medical (one amount, or by person and phase), then the
 * premiums the planner does not calculate. Both are today's dollars, indexed with the health inflation assumption (general inflation when blank). */
export default function HealthCostsFields({
  scenario,
  set,
  owners,
  collapsePremiums = false,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
  owners?: Owner[];
  /** The wizard keeps the premium grid folded away until it is wanted. */
  collapsePremiums?: boolean;
}) {
  const library = useQuery({ queryKey: ["locations"], queryFn: listLocations }).data ?? [];
  const names = personNames(scenario);
  const people: [Owner, string][] = [["taxpayer", names.taxpayer]];
  if (scenario.spouse) people.push(["spouse", names.spouse]);
  const shown = owners ? people.filter(([o]) => owners.includes(o)) : people;
  const premiums = (
    <PremiumsSection scenario={scenario} set={set} people={shown} library={library} />
  );
  return (
    <fieldset id={HEALTH_COSTS_ID} className="health-costs">
      <legend>Health costs</legend>
      <p className="muted" data-testid="health-costs-note">
        {SPENDING_NOTE}
      </p>
      <OutOfPocketSection scenario={scenario} set={set} people={shown} library={library} />
      {collapsePremiums ? (
        <details>
          <summary>Premiums the planner does not calculate (optional)</summary>
          {premiums}
        </details>
      ) : (
        premiums
      )}
    </fieldset>
  );
}

const noticeKey = (planId: number) => `rp.healthPremiumsNotice.dismissed.${planId}`;

function wasDismissed(planId: number): boolean {
  try {
    return localStorage.getItem(noticeKey(planId)) === "1";
  } catch {
    return false;
  }
}

/** One dismissible notice for plans saved before premiums were charged separately. */
export function HealthPremiumsNotice({
  planId,
  versions,
  onOpen,
}: {
  planId: number;
  versions: { schema_version: number }[];
  onOpen: () => void;
}) {
  const [dismissed, setDismissed] = useState(() => wasDismissed(planId));
  const existing = versions.some((v) => v.schema_version < HEALTH_PREMIUMS_SCHEMA);
  if (!existing || dismissed) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(noticeKey(planId), "1");
    } catch {
      // Storage unavailable: the notice just hides for this visit.
    }
    setDismissed(true);
  };
  return (
    <section className="notice health-premiums-notice" role="note" aria-label="Health premiums">
      <p>
        <strong>Health premiums are now charged separately.</strong> The ACA premium (less the
        credit), Medicare Part B and IRMAA are paid from your accounts each year. If you included
        health premiums in your yearly spending, remove them there so they are not counted twice.{" "}
        <button type="button" className="link" onClick={onOpen}>
          Open Health costs
        </button>
      </p>
      <button
        type="button"
        className="secondary"
        aria-label="Dismiss the health premiums notice"
        onClick={dismiss}
      >
        Dismiss
      </button>
    </section>
  );
}
