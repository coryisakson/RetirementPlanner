import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  listLocations,
  type HealthEstimate,
  type HealthPhase,
  type LocationProfile,
  type PersonHealthCosts,
  type PhaseHealthCosts,
  type Scenario,
  type LocationEntry,
} from "./api";
import { MoneyInput } from "./FormFields";
import { HEALTH_COSTS_NOT_IN_SPENDING } from "./help";

type Owner = "taxpayer" | "spouse";

/** The first plan schema that charges health premiums to cash; older plans see the notice. */
export const HEALTH_PREMIUMS_SCHEMA = 26;

/** Element id of the Health costs area, so other panels can link to it. */
export const HEALTH_COSTS_ID = "health-costs";

interface PhaseCopy {
  phase: HealthPhase;
  title: string;
  premiumHelp: string;
  calculated: string;
  enter: string;
}

/** What the planner calculates and what you enter, for each phase of a person's life. */
export const PHASES: PhaseCopy[] = [
  {
    phase: "working",
    title: "While working",
    premiumHelp: "health.costs.working.premium",
    calculated:
      "Nothing: on an employer plan there is no marketplace or Medicare charge to calculate.",
    enter:
      "Your share of the employer plan premium (what comes out of your pay) and your yearly out-of-pocket costs.",
  },
  {
    phase: "before_65",
    title: "Retired before 65",
    premiumHelp: "health.costs.before_65.premium",
    calculated:
      "On an ACA marketplace plan (add it under Health coverage above): the plan's premium less the premium tax credit, which moves with the year's income. A Medicaid check runs too.",
    enter:
      "A premium for coverage the planner does not calculate (a retiree or COBRA plan, dental) and your yearly out-of-pocket costs.",
  },
  {
    phase: "age_65_plus",
    title: "65 and over",
    premiumHelp: "health.costs.age_65_plus.premium",
    calculated:
      "Medicare Part B's standard premium for the months you are on it, plus the IRMAA surcharge (and the Part D surcharge when Part D is selected) from the tax rules.",
    enter:
      "An optional Medigap or supplement premium and your Part D plan premium (not a calculated rule value), and your yearly out-of-pocket costs.",
  },
];

const EMPTY: PhaseHealthCosts = {};

function entryOf(scenario: Scenario, person: Owner): PersonHealthCosts {
  return scenario.health?.costs?.find((c) => c.person === person) ?? { person };
}

/** The plan's locations that offer an estimate for `phase`. A plan keeps its own copy of each
 * profile, so one saved before estimates shipped takes them from the library's current copy. */
function estimatesFor(scenario: Scenario, phase: HealthPhase, library: LocationEntry[]) {
  const seen = new Set<string>();
  const out: { place: LocationProfile; estimate: HealthEstimate }[] = [];
  for (const p of [scenario.location, ...(scenario.locations ?? [])]) {
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    const estimates = p.health?.estimates?.length
      ? p.health.estimates
      : library.find((l) => l.profile.id === p.id)?.profile.health?.estimates;
    const estimate = estimates?.find((e) => e.phase === phase);
    if (estimate) out.push({ place: p, estimate });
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

const blank = (v: string | null | undefined) => v == null || v === "";

function PhaseBlock({
  scenario,
  person,
  label,
  copy,
  library,
  onChange,
}: {
  scenario: Scenario;
  person: Owner;
  label: string;
  copy: PhaseCopy;
  library: LocationEntry[];
  onChange: (c: PersonHealthCosts) => void;
}) {
  const entry = entryOf(scenario, person);
  const costs = entry[copy.phase] ?? EMPTY;
  const set = (patch: PhaseHealthCosts) =>
    onChange({ ...entry, [copy.phase]: { ...costs, ...patch } });
  const offers = estimatesFor(scenario, copy.phase, library);
  const [note, setNote] = useState("");
  const fillFromEstimate = (place: LocationProfile, e: HealthEstimate) => {
    // Fills only what is blank: an entry you typed is never replaced.
    const premium = blank(costs.premium_annual) ? inDollars(scenario, e, e.premium) : null;
    const oop = blank(costs.out_of_pocket_annual) ? inDollars(scenario, e, e.out_of_pocket) : null;
    const needsRate = e.currency !== "USD" && !scenario.assumptions.fx?.[e.currency];
    if (needsRate) {
      setNote(`Enter a ${e.currency} to USD rate under Locations first.`);
      return;
    }
    set({
      ...(premium !== null ? { premium_annual: premium } : {}),
      ...(oop !== null ? { out_of_pocket_annual: oop } : {}),
    });
    setNote(
      premium === null && oop === null
        ? `Nothing to fill: ${place.name || place.id} has no estimate for the blank fields.`
        : `Filled blanks from ${place.name || place.id} (${e.source}, as of ${e.as_of}).`,
    );
  };
  return (
    <div className="health-phase" role="group" aria-label={`${label}, ${copy.title}`}>
      <h4>{copy.title}</h4>
      <p className="muted small">
        <strong>The planner calculates:</strong> {copy.calculated}
      </p>
      <p className="muted small">
        <strong>You enter:</strong> {copy.enter}
      </p>
      <div className="row">
        <MoneyInput
          label={`${label}: yearly premium, ${copy.title.toLowerCase()} (today's $)`}
          help={copy.premiumHelp}
          nullable
          value={costs.premium_annual ?? ""}
          onChange={(v) => set({ premium_annual: v === "" ? null : v })}
        />
        <MoneyInput
          label={`${label}: yearly out-of-pocket, ${copy.title.toLowerCase()} (today's $)`}
          help="health.costs.out_of_pocket"
          nullable
          value={costs.out_of_pocket_annual ?? ""}
          onChange={(v) => set({ out_of_pocket_annual: v === "" ? null : v })}
        />
      </div>
      <p className="muted small" data-testid={`not-entered-${person}-${copy.phase}`}>
        {[
          blank(costs.premium_annual) ? "Premium: not entered (counts as 0)" : null,
          blank(costs.out_of_pocket_annual) ? "Out-of-pocket: not entered (counts as 0)" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {offers.map(({ place, estimate }) => (
        <p key={place.id} className="small">
          <button
            type="button"
            className="secondary"
            onClick={() => fillFromEstimate(place, estimate)}
          >
            Use estimate for {place.name || place.id}
          </button>{" "}
          <span className="muted">
            Fills blank boxes only. {estimate.note ? `${estimate.note} ` : ""}
            <a href={estimate.source} target="_blank" rel="noopener noreferrer">
              Source
            </a>
            , as of {estimate.as_of}.
          </span>
        </p>
      ))}
      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** The "Health costs" area: for each person and phase, what the planner calculates and what you
 * enter. Premiums and out-of-pocket are today's dollars, indexed like spending. */
export default function HealthCostsFields({
  scenario,
  set,
  owners,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
  owners?: Owner[];
}) {
  const library = useQuery({ queryKey: ["locations"], queryFn: listLocations }).data ?? [];
  const people: [Owner, string][] = [["taxpayer", scenario.taxpayer.name || "Taxpayer"]];
  if (scenario.spouse) people.push(["spouse", scenario.spouse.name || "Spouse"]);
  const shown = owners ? people.filter(([o]) => owners.includes(o)) : people;
  const health = scenario.health ?? { coverage: [], prior_magi: {}, near_cliff_margin: "5000" };
  const setEntry = (c: PersonHealthCosts) => {
    const rest = (health.costs ?? []).filter((x) => x.person !== c.person);
    set({ health: { ...health, costs: [...rest, c] } });
  };
  return (
    <fieldset id={HEALTH_COSTS_ID} className="health-costs">
      <legend>Health costs</legend>
      <p className="muted" data-testid="health-costs-note">
        {HEALTH_COSTS_NOT_IN_SPENDING}
      </p>
      {shown.map(([owner, label]) => (
        <div key={owner} className="health-person">
          {shown.length > 1 && <h3>{label}</h3>}
          {PHASES.map((copy) => (
            <PhaseBlock
              key={copy.phase}
              scenario={scenario}
              person={owner}
              label={label}
              copy={copy}
              library={library}
              onChange={setEntry}
            />
          ))}
        </div>
      ))}
      <p className="muted small">
        Household medical figure (Health coverage above): used for out-of-pocket only in years where
        nobody has an out-of-pocket entry here, so nothing is counted twice.
      </p>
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
