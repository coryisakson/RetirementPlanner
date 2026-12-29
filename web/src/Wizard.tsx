import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { barePath, plainError, serverIssue, validationErrors } from "./errors";
import {
  createPlan,
  fetchSample,
  listLocations,
  runProjection,
  type PersonPlan,
  type ProjectionResult,
  type Scenario,
} from "./api";
import Explainer from "./Explainer";
import { Check, Field } from "./FormFields";
import HealthCostsFields, { HEALTH_COSTS_ID } from "./HealthCosts";
import { confirmRemoveSpouse, withoutSpouse } from "./medical";
import { money } from "./format";
import { TYPICAL_VALUES } from "./help";
import { BlockedNote, StaleResultsNote, useNumberBlocked } from "./NumberInput";
import { placeTitle } from "./placeLabels";
import PlanSummary from "./PlanSummary";
import { DRAFT_DELAY_MS } from "./ProjectionPage";
import SocialSecurityCard from "./PlanSwitches";
import {
  AccountsFields,
  AssumptionsFields,
  HouseholdFields,
  PersonFields,
  PersonIncomeFields,
  SpendingFields,
  inputTabOf,
} from "./ScenarioForm";
import { blankDraft, clearDraft, loadDraft, loadStep, saveDraft } from "./wizardDraft";
import { shortfallLabel } from "./shortfall";
import PhoneFold from "./PhoneFold";
import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";

export const WIZARD_STEPS = [
  { id: "household", title: "About you" },
  { id: "accounts", title: "Accounts" },
  { id: "income", title: "Income and Social Security" },
  { id: "spending", title: "Spending" },
  { id: "assumptions", title: "Assumptions" },
  { id: "review", title: "Review and create" },
] as const;

const LAST = WIZARD_STEPS.length - 1;

/** A person with nothing entered yet, for "Add a spouse" (D1: no date copied from the taxpayer). */
function newSpouse(s: Scenario): PersonPlan {
  return {
    name: "",
    birth_date: "",
    retirement_date: null,
    wages: "0.00",
    life_expectancy: s.taxpayer.life_expectancy,
    social_security: null,
  };
}

/** "Where do you live now?" (I-S2): a place from the library becomes the plan's own place and
 * its only listed one; none picked leaves the plan with no state or local tax. */
function WhereYouLiveNow({
  scenario,
  set,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
}) {
  const library = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const places = (library.data ?? [])
    .map((e) => e.profile)
    .sort((a, b) => placeTitle(a).localeCompare(placeTitle(b)));
  return (
    <>
      <Field label="Where do you live now?">
        <select
          value={scenario.location?.id ?? ""}
          onChange={(e) => {
            const p = places.find((x) => x.id === e.target.value);
            set(p ? { location: p, locations: [p] } : { location: null, locations: [] });
          }}
        >
          <option value="">Not picked (no state or local tax)</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {placeTitle(p)}
            </option>
          ))}
        </select>
      </Field>
      <p className="muted help">
        Sets state and local income tax and property tax. Not listed? Leave it, and add your place
        under Where you live once the plan is made.
      </p>
    </>
  );
}

/** Birth year plus 65: the year Medicare starts (the engine's default coverage from 65). */
function medicareYear(p: PersonPlan): number {
  return Number(p.birth_date.slice(0, 4)) + 65;
}

const isZero = (v: string | null | undefined) => !v || Number(v) === 0;

/** What a wizard draft still lacks: `needed` stops Create (the server needs it), `check` are
 * warnings, including every value still at the sample's starting value (criterion 1). */
export function draftChecks(
  scenario: Scenario,
  blank: Scenario | null,
): { needed: { text: string; step: number }[]; check: { text: string; step: number }[] } {
  const needed: { text: string; step: number }[] = [];
  const check: { text: string; step: number }[] = [];
  const people: [string, PersonPlan][] = [["You", scenario.taxpayer]];
  if (scenario.spouse) people.push(["Your spouse", scenario.spouse]);
  for (const [who, p] of people) {
    const owner = who === "You" ? "taxpayer" : "spouse";
    if (!p.birth_date)
      needed.push({ text: `${who === "You" ? "Your" : "Your spouse's"} birth date`, step: 0 });
    if (!p.retirement_date)
      check.push({
        text: isZero(p.wages)
          ? `${who}: no retirement date or wages entered, so the plan counts this person as already retired.`
          : `${who}: wages but no retirement date, so the wages run every year of the plan.`,
        step: 0,
      });
    else if (p.birth_date) {
      const retired = Number(p.retirement_date.slice(0, 4));
      const medicare = medicareYear(p);
      const covered = (scenario.health?.coverage ?? []).some((c) => c.person === owner);
      if (retired < medicare && !covered)
        check.push({
          text: `${who}: health insurance from ${retired} until Medicare in ${medicare} isn't entered, so no premium or marketplace credit is counted. Add it on the Health tab once the plan is made.`,
          step: 0,
        });
    }
    if (!p.social_security) check.push({ text: `${who}: Social Security isn't entered.`, step: 2 });
  }
  if (!scenario.name.trim()) check.push({ text: "The plan has no name.", step: 0 });
  if (!scenario.location)
    check.push({
      text: "Where you live isn't picked: no state or local tax is counted.",
      step: 0,
    });
  if (scenario.accounts.length === 0)
    check.push({
      text: "No accounts entered: the projection starts with nothing saved.",
      step: 1,
    });
  if (blank) {
    if (scenario.spending.annual === blank.spending.annual)
      check.push({ text: "Annual spending is still the starting value.", step: 3 });
    for (const [who, p] of people)
      if (p.life_expectancy === blank.taxpayer.life_expectancy)
        check.push({
          text: `${who}: plan-until age (${p.life_expectancy}) is still the starting value.`,
          step: 0,
        });
    const a = scenario.assumptions;
    const b = blank.assumptions;
    if (
      a.inflation === b.inflation &&
      a.returns.stocks === b.returns.stocks &&
      a.returns.bonds === b.returns.bonds &&
      a.returns.cash === b.returns.cash
    )
      check.push({ text: "Inflation and returns are still the starting values.", step: 4 });
  }
  return { needed, check };
}

function StepBody({
  id,
  scenario,
  set,
}: {
  id: (typeof WIZARD_STEPS)[number]["id"];
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
}) {
  const ssOff = scenario.never_claim_social_security ?? false;
  const claimLocked = scenario.ss_claim_early_reinvest ?? false;
  switch (id) {
    case "household":
      return (
        <>
          <HouseholdFields scenario={scenario} set={set} basic />
          <PersonFields
            owner="taxpayer"
            person={scenario.taxpayer}
            startYear={scenario.start_year}
            onChange={(p) => set({ taxpayer: p })}
            basic
          />
          <WhereYouLiveNow scenario={scenario} set={set} />
          <Check
            label="Add a spouse"
            checked={scenario.spouse !== null}
            onChange={(on) => {
              if (on) set({ filing_status: "mfj", spouse: newSpouse(scenario) });
              else if (confirmRemoveSpouse(scenario)) set(withoutSpouse(scenario, "single"));
            }}
          />
          {scenario.spouse && (
            <PersonFields
              owner="spouse"
              person={scenario.spouse}
              startYear={scenario.start_year}
              onChange={(p) => set({ spouse: p })}
              basic
            />
          )}
        </>
      );
    case "accounts":
      return <AccountsFields scenario={scenario} set={set} />;
    case "income":
      return (
        <>
          <Explainer id="income" />
          <PersonIncomeFields
            owner="taxpayer"
            person={scenario.taxpayer}
            ssOff={ssOff}
            claimLocked={claimLocked}
            onChange={(p) => set({ taxpayer: p })}
          />
          {scenario.spouse && (
            <PersonIncomeFields
              owner="spouse"
              person={scenario.spouse}
              ssOff={ssOff}
              claimLocked={claimLocked}
              onChange={(p) => set({ spouse: p })}
            />
          )}
          <SocialSecurityCard scenario={scenario} set={set} />
        </>
      );
    case "spending":
      return (
        <>
          <SpendingFields
            scenario={scenario}
            set={set}
            onOpenHealthCosts={() =>
              document.getElementById(HEALTH_COSTS_ID)?.scrollIntoView?.({ block: "start" })
            }
          />
          <HealthCostsFields scenario={scenario} set={set} collapsePremiums />
        </>
      );
    case "assumptions":
      return (
        <>
          <AssumptionsFields scenario={scenario} set={set} />
          <p className="muted help">{TYPICAL_VALUES}</p>
        </>
      );
    default:
      return null;
  }
}

/** The wizard step that owns an input tab (`INPUT_TABS` id); null for tabs the wizard skips. */
const STEP_OF_TAB: Record<string, number> = {
  household: 0,
  accounts: 1,
  income: 2,
  spending: 3,
  assumptions: 4,
};

function stepOfPath(path: string): number | null {
  const tab = inputTabOf(path);
  return tab === null ? null : (STEP_OF_TAB[tab] ?? null);
}

/** The path/message pairs of a 422; the create endpoint nests the scenario under `scenario.`. */
function validationItems(error: Error | null): { path: string; msg: string }[] {
  return validationErrors(error).map((e) => ({ path: barePath(e.path), msg: e.message }));
}

function GoToStep({ step, goTo }: { step: number; goTo: (step: number) => void }) {
  const title = WIZARD_STEPS[step].title;
  return (
    <button
      type="button"
      className="link go-to-step"
      aria-label={`Go to step ${title}`}
      onClick={() => goTo(step)}
    >
      Go to step
    </button>
  );
}

/** Slim headline of the draft's projection, shown on every step once there is an account. */
function ProjectionStrip({ result }: { result: ProjectionResult }) {
  const s = result.summary;
  const shortfall = s.shortfall_years.length;
  return (
    <section className="wizard-strip" aria-label="Projection so far">
      <strong>Projection so far:</strong>{" "}
      {shortfall > 0 ? shortfallLabel(s.shortfall_years) : `Funded through ${result.end_year}`}
      {" · "}Net to heirs {s.net_to_heirs == null ? "-" : money(Number(s.net_to_heirs))}
    </section>
  );
}

/** Last step: the read-only plan summary, what is still unfinished (warnings, not blockers),
 * the server's validation paths when a create failed, and the Create button. */
function ReviewStep({
  scenario,
  blank,
  goTo,
  error,
  pending,
  onCreate,
}: {
  scenario: Scenario;
  blank: Scenario | null;
  goTo: (step: number) => void;
  error: Error | null;
  pending: boolean;
  onCreate: () => void;
}) {
  const blocked = useNumberBlocked();
  const { needed, check: warnings } = draftChecks(scenario, blank);
  // Create with something the server needs still empty lists it here instead of posting.
  const [tried, setTried] = useState(false);
  const items = validationItems(error);
  return (
    <div className="wizard-review">
      {needed.length > 0 && (
        <div role={tried ? "alert" : undefined} className={tried ? "error" : "notice"}>
          <p>Fill these in first:</p>
          <ul>
            {needed.map((n) => (
              <li key={n.text}>
                {n.text} <GoToStep step={n.step} goTo={goTo} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <div role="alert" className="error">
          {items.length > 0 ? (
            <>
              <p>The server rejected the plan. Fix these and create it again:</p>
              <ul>
                {items.map((it, i) => {
                  const step = stepOfPath(it.path);
                  const plain = serverIssue(it.path, it.msg, scenario);
                  return (
                    <li key={i}>
                      {plain.label}: {plain.message}{" "}
                      {step !== null && <GoToStep step={step} goTo={goTo} />}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p>Could not create the plan: {plainError(error, scenario)}</p>
          )}
        </div>
      )}
      {warnings.length > 0 && (
        <>
          <p>Still to check (you can create the plan anyway):</p>
          <ul aria-label="Unfinished items">
            {warnings.map((w) => (
              <li key={w.text}>
                <span aria-hidden="true">⚠ </span>
                {w.text} <GoToStep step={w.step} goTo={goTo} />
              </li>
            ))}
          </ul>
        </>
      )}
      <PlanSummary
        scenario={scenario}
        onOpenInput={(id) => {
          const step = STEP_OF_TAB[id];
          if (step !== undefined) goTo(step);
        }}
      />
      <div className="actions">
        <button
          type="button"
          disabled={pending || blocked}
          onClick={() => {
            setTried(true);
            if (needed.length === 0) onCreate();
          }}
        >
          Create plan
        </button>
        <BlockedNote what="Creating the plan" />
      </div>
    </div>
  );
}

/** The guided new-plan page (`#/new`): nothing is saved to the server until the last step. The
 * draft lives in state and in sessionStorage, so a reload keeps it. */
export default function Wizard({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  /** Called with the new plan's id once the last step has created it. */
  onCreated?: (id: number) => void;
}) {
  const client = useQueryClient();
  const sample = useQuery({ queryKey: ["sample"], queryFn: fetchSample });
  // The draft is the stored one, else the blank one built from the sample; edits replace it.
  const [edited, setDraft] = useState<Scenario | null>(loadDraft);
  // A draft found in the browser when the page opened: say so, and offer a fresh start.
  const [restored, setRestored] = useState(() => edited !== null);
  const blank = useMemo(() => (sample.data ? blankDraft(sample.data) : null), [sample.data]);
  const draft = edited ?? blank;
  const [step, setStep] = useState(() => Math.min(loadStep(), LAST));
  const phone = useMediaQuery(PHONE_QUERY);
  const blocked = useNumberBlocked();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const finished = useRef(false); // created or cancelled: the draft must not be written again

  useEffect(() => {
    // An untouched blank draft is not stored, so reopening it later is not "an unfinished plan".
    if (draft && !finished.current && (edited !== null || step > 0)) saveDraft(draft, step);
  }, [draft, edited, step]);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);

  // "Projection so far": a debounced run of the draft once it holds an account.
  const [settled, setSettled] = useState<Scenario | null>(null);
  useEffect(() => {
    if (!draft) return;
    const t = setTimeout(() => setSettled(draft), DRAFT_DELAY_MS);
    return () => clearTimeout(t);
  }, [draft]);
  const projection = useQuery({
    queryKey: ["wizard-projection", settled],
    queryFn: () => runProjection(settled as Scenario),
    // Not before the birth dates are in: the server cannot run a person without one.
    enabled:
      settled !== null &&
      settled.accounts.length > 0 &&
      !!settled.taxpayer.birth_date &&
      (!settled.spouse || !!settled.spouse.birth_date),
    retry: false,
    placeholderData: keepPreviousData,
  });

  const create = useMutation({
    mutationFn: (s: Scenario) => createPlan(s.name.trim() || "New plan", s),
    onSuccess: async (plan) => {
      finished.current = true;
      clearDraft();
      await client.invalidateQueries({ queryKey: ["plans"] });
      onCreated?.(plan.id);
    },
  });

  const startOver = () => {
    clearDraft();
    setDraft(null);
    setStep(0);
    setSettled(null);
    setRestored(false);
  };

  const cancel = () => {
    finished.current = true;
    clearDraft();
    onCancel();
  };

  if (!draft) {
    return sample.error ? (
      <p role="alert" className="error">
        Could not load the starting values: {plainError(sample.error)}
      </p>
    ) : (
      <p>Loading…</p>
    );
  }

  const set = (patch: Partial<Scenario>) => setDraft({ ...draft, ...patch });
  const current = WIZARD_STEPS[step];
  return (
    <div className="wizard">
      <h2 className="page-title">New plan</h2>
      {(!phone || step === 0) && (
        <p className="muted">
          About 5 minutes. Your answers stay in this browser until you finish; then the plan is
          saved on your server. Returns, inflation, spending and the plan-until age start from
          typical values to replace; everything about you, your savings and heirs starts empty.
        </p>
      )}
      {restored && (
        <p className="notice" role="status">
          Continuing your unfinished plan.{" "}
          <button type="button" className="link" onClick={startOver}>
            Start over
          </button>
        </p>
      )}
      {phone ? (
        <PhoneFold
          className="wizard-steps-fold"
          summary={`Step ${step + 1} of ${WIZARD_STEPS.length}: ${current.title}`}
        >
          <ol className="wizard-steps" aria-label="Steps">
            {WIZARD_STEPS.map((s, i) => (
              <li
                key={s.id}
                className={i < step ? "visited" : undefined}
                aria-current={i === step ? "step" : undefined}
              >
                <button type="button" className="link" onClick={() => setStep(i)}>
                  {s.title}
                </button>
                {i === step && <span className="visually-hidden"> (current step)</span>}
                {i < step && <span className="visually-hidden"> (completed)</span>}
              </li>
            ))}
          </ol>
        </PhoneFold>
      ) : (
        <>
          <p>
            <progress
              max={WIZARD_STEPS.length}
              value={step + 1}
              aria-labelledby="wizard-progress-text"
            />{" "}
            <span id="wizard-progress-text">
              Step {step + 1} of {WIZARD_STEPS.length}
            </span>
          </p>
          <ol className="wizard-steps" aria-label="Steps">
            {WIZARD_STEPS.map((s, i) => (
              <li
                key={s.id}
                className={i < step ? "visited" : undefined}
                aria-current={i === step ? "step" : undefined}
              >
                <button type="button" className="link" onClick={() => setStep(i)}>
                  {s.title}
                </button>
                {i === step && <span className="visually-hidden"> (current step)</span>}
                {i < step && <span className="visually-hidden"> (completed)</span>}
              </li>
            ))}
          </ol>
        </>
      )}
      {projection.data && settled && settled.accounts.length > 0 && (
        <>
          <StaleResultsNote />
          <ProjectionStrip result={projection.data} />
        </>
      )}
      <section aria-labelledby="wizard-heading" className="wizard-step">
        <h3 id="wizard-heading" tabIndex={-1} ref={heading}>
          {current.title}
        </h3>
        {current.id === "review" ? (
          <ReviewStep
            scenario={draft}
            blank={blank}
            goTo={setStep}
            error={create.error}
            pending={create.isPending}
            onCreate={() => create.mutate(draft)}
          />
        ) : (
          <form
            className="wizard-form"
            aria-label={current.title}
            onSubmit={(e) => e.preventDefault()}
          >
            <StepBody id={current.id} scenario={draft} set={set} />
          </form>
        )}
      </section>
      <BlockedNote what="Moving on" />
      <div className="actions wizard-nav">
        <button
          type="button"
          className="secondary"
          disabled={step === 0}
          onClick={() => setStep(step - 1)}
        >
          Back
        </button>
        {step < LAST && (
          <>
            <button type="button" disabled={blocked} onClick={() => setStep(step + 1)}>
              Next
            </button>
            <button
              type="button"
              className="secondary"
              disabled={blocked}
              onClick={() => setStep(step + 1)}
            >
              Skip this step
            </button>
            <button
              type="button"
              className="secondary"
              disabled={blocked}
              onClick={() => setStep(LAST)}
            >
              Skip to review
            </button>
          </>
        )}
        <button type="button" className="secondary" onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
