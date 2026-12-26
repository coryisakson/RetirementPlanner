import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  createPlan,
  fetchSample,
  runProjection,
  type PersonPlan,
  type ProjectionResult,
  type Scenario,
} from "./api";
import Explainer from "./Explainer";
import { Check } from "./FormFields";
import HealthCostsFields, { HEALTH_COSTS_ID } from "./HealthCosts";
import { healthWithoutSpouse } from "./medical";
import { money } from "./format";
import { TYPICAL_VALUES } from "./help";
import { BlockedNote, StaleResultsNote, useNumberBlocked } from "./NumberInput";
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

/** A person with nothing entered yet, for "Add a spouse" (dates start at the taxpayer's). */
function newSpouse(s: Scenario): PersonPlan {
  return {
    name: "",
    birth_date: s.taxpayer.birth_date,
    retirement_date: null,
    wages: "0.00",
    life_expectancy: s.taxpayer.life_expectancy,
    social_security: null,
  };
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
            title="Taxpayer"
            person={scenario.taxpayer}
            onChange={(p) => set({ taxpayer: p })}
            basic
          />
          <Check
            label="Add a spouse"
            checked={scenario.spouse !== null}
            onChange={(on) =>
              set(
                on
                  ? { filing_status: "mfj", spouse: newSpouse(scenario) }
                  : {
                      filing_status: "single",
                      spouse: null,
                      accounts: scenario.accounts.filter((a) => a.account.owner !== "spouse"),
                      ...healthWithoutSpouse(scenario),
                    },
              )
            }
          />
          {scenario.spouse && (
            <PersonFields
              title="Spouse"
              person={scenario.spouse}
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
            title="Taxpayer wages and Social Security"
            person={scenario.taxpayer}
            ssOff={ssOff}
            claimLocked={claimLocked}
            onChange={(p) => set({ taxpayer: p })}
          />
          {scenario.spouse && (
            <PersonIncomeFields
              title="Spouse wages and Social Security"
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

/** The "path: message" pairs of a 422 (the same text the editor reads its tab badges from);
 * the create endpoint nests the scenario under `scenario.`. */
function validationItems(error: Error | null): { path: string; msg: string }[] {
  if (!(error instanceof ApiError) || error.status !== 422) return [];
  return error.message.split("; ").map((part) => {
    const i = part.indexOf(": ");
    const path = (i < 0 ? part : part.slice(0, i)).replace(/^scenario\./, "");
    return { path, msg: i < 0 ? "" : part.slice(i + 2) };
  });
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
  const warnings: { text: string; step: number }[] = [];
  if (!scenario.name.trim()) warnings.push({ text: "The plan has no name.", step: 0 });
  if (blank && scenario.taxpayer.birth_date === blank.taxpayer.birth_date)
    warnings.push({ text: "Birth date is still the starting value.", step: 0 });
  if (scenario.accounts.length === 0)
    warnings.push({
      text: "No accounts entered: the projection starts with nothing saved.",
      step: 1,
    });
  if (blank && scenario.spending.annual === blank.spending.annual)
    warnings.push({ text: "Annual spending is still the starting value.", step: 3 });
  const items = validationItems(error);
  return (
    <div className="wizard-review">
      {error && (
        <div role="alert" className="error">
          {items.length > 0 ? (
            <>
              <p>The server rejected the plan. Fix these and create it again:</p>
              <ul>
                {items.map((it, i) => {
                  const step = stepOfPath(it.path);
                  return (
                    <li key={i}>
                      {it.path}: {it.msg} {step !== null && <GoToStep step={step} goTo={goTo} />}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p>Could not create the plan: {error.message}</p>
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
        <button type="button" disabled={pending || blocked} onClick={onCreate}>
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
    enabled: settled !== null && settled.accounts.length > 0,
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
        Could not load the starting values: {sample.error.message}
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
          saved on your server. Returns, inflation, spending and your personal details start from
          sample values to replace; accounts and spouse start empty.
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
          disabled={step === 0 || blocked}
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
