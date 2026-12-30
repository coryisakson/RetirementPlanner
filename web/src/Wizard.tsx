import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { barePath, plainError, serverIssue, validationErrors } from "./errors";
import {
  ApiError,
  createPlan,
  deleteWizardDraft,
  fetchSample,
  getWizardDraft,
  listLocations,
  putWizardDraft,
  runProjection,
  type PersonPlan,
  type ProjectionResult,
  type Scenario,
  type WizardDraft,
} from "./api";
import { Check, Field } from "./FormFields";
import HealthCostsFields, { HEALTH_COSTS_ID } from "./HealthCosts";
import { confirmRemoveSpouse, withoutSpouse } from "./medical";
import { ageInYearText, ageOn, ageOnText, money, toPercent } from "./format";
import NumberInput, { BlockedNote, StaleResultsNote, useNumberBlocked } from "./NumberInput";
import { placeTitle } from "./placeLabels";
import PlanSummary from "./PlanSummary";
import { DRAFT_DELAY_MS } from "./ProjectionPage";
import {
  AccountsFields,
  AssumptionsFields,
  PersonIncomeFields,
  SpendingFields,
  accountBalance,
  inputTabOf,
  startYearBounds,
} from "./ScenarioForm";
import {
  DELETE_UNFINISHED,
  WIZARD_STEPS,
  blankDraft,
  clearDraft,
  loadDraft,
  loadStamp,
  loadStep,
  saveDraft,
  saveStamp,
} from "./wizardDraft";
import { shortfallLabel } from "./shortfall";
import PhoneFold from "./PhoneFold";
import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";

export { WIZARD_STEPS } from "./wizardDraft";

const LAST = WIZARD_STEPS.length - 1;

type Owner = "taxpayer" | "spouse";

/** A person with nothing entered yet, for "Me and my spouse/partner" (D1: no date copied). */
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

/** "Where do you live?" (I-S2): a place from the library becomes the plan's own place and its
 * only listed one; none picked leaves the plan with no state or local tax. */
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
      <Field label="Where do you live?" hint="Sets state and local income tax and property tax.">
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
        Not listed? Leave it, and add your place under Where you live once the plan is made.
      </p>
    </>
  );
}

/** Birth year plus 65: the year Medicare starts (the engine's default coverage from 65). */
function medicareYear(p: PersonPlan): number {
  return Number(p.birth_date.slice(0, 4)) + 65;
}

const isZero = (v: string | null | undefined) => !v || Number(v) === 0;

/** "Are you working?" before anything is chosen: a stop date or wages say yes; neither, no
 * answer yet (an unanswered person counts as retired, and Review says so). */
function workingOf(p: PersonPlan | null): boolean | null {
  if (!p) return null;
  return p.retirement_date || !isZero(p.wages) ? true : null;
}

/** True when the draft's inflation and returns are still the starting ("Middle") values. */
function middleMarket(s: Scenario, blank: Scenario | null): boolean {
  if (!blank) return true;
  return JSON.stringify(s.assumptions) === JSON.stringify(blank.assumptions);
}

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

/** Whether a step holds what it asks for: ✓ once passed, else "–" (skipped). Spending and
 * Markets always hold values, so passing them is enough. */
function stepFilled(i: number, s: Scenario): boolean {
  const people = s.spouse ? [s.taxpayer, s.spouse] : [s.taxpayer];
  switch (WIZARD_STEPS[i].id) {
    case "household":
      return people.every((p) => !!p.birth_date);
    case "accounts":
      return s.accounts.length > 0;
    case "income":
      return people.some((p) => !isZero(p.wages) || p.social_security !== null);
    case "review":
      return false;
    default:
      return true;
  }
}

/** One person on step 1: first name, date of birth, working or retired, plan-until age. */
function AboutPerson({
  owner,
  person,
  startYear,
  working,
  onWorking,
  onChange,
}: {
  owner: Owner;
  person: PersonPlan;
  startYear: number;
  working: boolean | null;
  onWorking: (on: boolean) => void;
  onChange: (p: PersonPlan) => void;
}) {
  const set = (patch: Partial<PersonPlan>) => onChange({ ...person, ...patch });
  const you = owner === "taxpayer";
  return (
    <fieldset data-owner={owner} data-issue-prefix={you ? "You" : "Your spouse"}>
      <legend>{you ? "You" : "Your spouse or partner"}</legend>
      <Field label={you ? "Your first name" : "Your spouse's first name"}>
        <input value={person.name ?? ""} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="Date of birth" hint={ageInYearText(person.birth_date, startYear)}>
        <input
          type="date"
          required
          data-path={`${owner}.birth_date`}
          value={person.birth_date}
          onChange={(e) => set({ birth_date: e.target.value })}
        />
      </Field>
      <div
        role="radiogroup"
        aria-label={you ? "Are you working?" : "Is your spouse working?"}
        className="wizard-choice"
      >
        <p className="wizard-question">{you ? "Are you working?" : "Is your spouse working?"}</p>
        <label className="radio">
          <input
            type="radio"
            name={`working-${owner}`}
            checked={working === true}
            onChange={() => onWorking(true)}
          />{" "}
          Yes
        </label>
        <label className="radio">
          <input
            type="radio"
            name={`working-${owner}`}
            checked={working === false}
            onChange={() => {
              onWorking(false);
              set({ retirement_date: null, wages: "0.00" });
            }}
          />{" "}
          No, already retired
        </label>
      </div>
      {working === true && (
        <Field
          label="I plan to stop on"
          help="taxpayer.retirement_date"
          hint={ageOnText(person.birth_date, person.retirement_date)}
        >
          <input
            type="date"
            data-path={`${owner}.retirement_date`}
            value={person.retirement_date ?? ""}
            onChange={(e) => set({ retirement_date: e.target.value || null })}
          />
        </Field>
      )}
      <Field label="Plan until age" help="taxpayer.life_expectancy" hint="Most plans use 90–95.">
        <NumberInput
          min={50}
          max={120}
          inputMode="numeric"
          data-path={`${owner}.life_expectancy`}
          value={person.life_expectancy}
          onValue={(n) => set({ life_expectancy: n })}
        />
      </Field>
    </fieldset>
  );
}

/** Step 1: the people, who is in the plan (this decides the filing status), where they live, and
 * the plan name, first year and head of household folded under More options. */
function AboutYouStep({
  scenario,
  set,
  working,
  setWorking,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
  working: Record<Owner, boolean | null>;
  setWorking: (owner: Owner, on: boolean) => void;
}) {
  const [years] = useState(() => startYearBounds(scenario.start_year));
  const couple = scenario.spouse !== null;
  const person = (owner: Owner, p: PersonPlan) => (
    <AboutPerson
      owner={owner}
      person={p}
      startYear={scenario.start_year}
      working={working[owner]}
      onWorking={(on) => setWorking(owner, on)}
      onChange={(next) => set(owner === "taxpayer" ? { taxpayer: next } : { spouse: next })}
    />
  );
  return (
    <>
      {person("taxpayer", scenario.taxpayer)}
      <div role="radiogroup" aria-label="Who's in this plan?" className="wizard-choice">
        <p className="wizard-question">Who&apos;s in this plan?</p>
        <label className="radio">
          <input
            type="radio"
            name="who"
            checked={!couple}
            onChange={() => {
              if (confirmRemoveSpouse(scenario)) set(withoutSpouse(scenario, "single"));
            }}
          />{" "}
          Just me
        </label>
        <label className="radio">
          <input
            type="radio"
            name="who"
            checked={couple}
            onChange={() => set({ filing_status: "mfj", spouse: newSpouse(scenario) })}
          />{" "}
          Me and my spouse/partner
        </label>
      </div>
      {scenario.spouse && person("spouse", scenario.spouse)}
      <WhereYouLiveNow scenario={scenario} set={set} />
      <details className="wizard-more">
        <summary>
          More options: plan name “{scenario.name}”, first year {scenario.start_year}
          {scenario.filing_status === "hoh" ? ", head of household" : ""}
        </summary>
        <Field label="Plan name">
          <input value={scenario.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="First plan year" help="start_year">
          <NumberInput
            min={years.min}
            max={years.max}
            inputMode="numeric"
            data-path="start_year"
            value={scenario.start_year}
            onValue={(n) => set({ start_year: n })}
          />
        </Field>
        {!couple && (
          <Check
            label="File as head of household"
            help="filing_status"
            checked={scenario.filing_status === "hoh"}
            onChange={(on) => set({ filing_status: on ? "hoh" : "single" })}
          />
        )}
      </details>
    </>
  );
}

/** "Wages stop 07/2030 (change)": step 1's stop date, read-only on the income step. */
function WagesStop({
  owner,
  person,
  goTo,
}: {
  owner: Owner;
  person: PersonPlan;
  goTo: (step: number) => void;
}) {
  const d = person.retirement_date;
  if (!d) return null;
  const who = owner === "taxpayer" ? "your" : "your spouse's";
  const wages = owner === "taxpayer" ? "Wages" : "Your spouse's wages";
  return (
    <p className="muted help">
      {`${wages} stop ${d.slice(5, 7)}/${d.slice(0, 4)} (`}
      <button
        type="button"
        className="link"
        aria-label={`Change ${who} stop date`}
        onClick={() => goTo(0)}
      >
        change
      </button>
      )
    </p>
  );
}

/** Step 5: "Middle of the road" (today's starting values) or "My own numbers". Owner decision
 * D4: Cautious and Hopeful need a cited source per set, and none is agreed, so only these two. */
function MarketsStep({
  scenario,
  blank,
  set,
}: {
  scenario: Scenario;
  blank: Scenario | null;
  set: (patch: Partial<Scenario>) => void;
}) {
  const [own, setOwn] = useState(() => !middleMarket(scenario, blank));
  const b = (blank ?? scenario).assumptions;
  return (
    <>
      <div role="radiogroup" aria-label="How should markets behave?" className="wizard-choice">
        <p className="wizard-question">How should markets behave?</p>
        <label className="radio">
          <input
            type="radio"
            name="markets"
            checked={!own}
            onChange={() => {
              setOwn(false);
              if (blank) set({ assumptions: blank.assumptions });
            }}
          />{" "}
          Middle of the road{" "}
          <span className="muted">
            inflation {toPercent(b.inflation)}% · stocks {toPercent(b.returns.stocks)}% · bonds{" "}
            {toPercent(b.returns.bonds)}%
          </span>
        </label>
        <label className="radio">
          <input type="radio" name="markets" checked={own} onChange={() => setOwn(true)} /> My own
          numbers
        </label>
      </div>
      <p className="muted help">
        Returns are before inflation; these are assumptions, not forecasts. You can change them
        later under Assumptions.
      </p>
      {own && <AssumptionsFields scenario={scenario} set={set} realEstate={false} />}
    </>
  );
}

function StepBody({
  id,
  scenario,
  blank,
  set,
  goTo,
  working,
  setWorking,
}: {
  id: (typeof WIZARD_STEPS)[number]["id"];
  scenario: Scenario;
  blank: Scenario | null;
  set: (patch: Partial<Scenario>) => void;
  goTo: (step: number) => void;
  working: Record<Owner, boolean | null>;
  setWorking: (owner: Owner, on: boolean) => void;
}) {
  switch (id) {
    case "household":
      return (
        <AboutYouStep scenario={scenario} set={set} working={working} setWorking={setWorking} />
      );
    case "accounts": {
      const total = scenario.accounts.reduce((n, p) => n + accountBalance(p), 0);
      return (
        <>
          <p>Use your most recent statement (Dec 31, {scenario.start_year - 1}).</p>
          <AccountsFields scenario={scenario} set={set} />
          <p className="wizard-total">Total so far: {money(total)}</p>
        </>
      );
    }
    case "income":
      return (
        <>
          <p className="muted help">
            Wages are paid until the stop date, then end. Social Security starts at the claim age
            you enter.
          </p>
          {(["taxpayer", "spouse"] as const).map((owner) => {
            const p = owner === "taxpayer" ? scenario.taxpayer : scenario.spouse;
            if (!p) return null;
            return (
              <div key={owner}>
                <WagesStop owner={owner} person={p} goTo={goTo} />
                <PersonIncomeFields
                  owner={owner}
                  person={p}
                  onChange={(next) =>
                    set(owner === "taxpayer" ? { taxpayer: next } : { spouse: next })
                  }
                />
              </div>
            );
          })}
        </>
      );
    case "spending":
      return (
        <>
          <SpendingFields
            scenario={scenario}
            set={set}
            guided
            onOpenHealthCosts={() =>
              document.getElementById(HEALTH_COSTS_ID)?.scrollIntoView?.({ block: "start" })
            }
          />
          <HealthCostsFields scenario={scenario} set={set} collapsePremiums />
        </>
      );
    case "assumptions":
      return <MarketsStep scenario={scenario} blank={blank} set={set} />;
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
  return (
    <button type="button" className="link go-to-step" onClick={() => goTo(step)}>
      Go to {WIZARD_STEPS[step].title}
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
      {" · "}Left at the end {money(Number(s.ending_balance))}
    </section>
  );
}

/** One line of the Review checklist: ✓ when the step holds what it asks, ⚠ with a way back. */
function ReadyLine({
  ok,
  text,
  step,
  goTo,
}: {
  ok: boolean;
  text: string;
  step: number;
  goTo: (step: number) => void;
}) {
  return (
    <li className={ok ? "ready-ok" : "ready-warn"}>
      <span aria-hidden="true">{ok ? "✓ " : "⚠ "}</span>
      <span>{text}</span> {!ok && <GoToStep step={step} goTo={goTo} />}
    </li>
  );
}

function personLine(who: string, p: PersonPlan, s: Scenario): string {
  const age = p.birth_date ? `${s.start_year - Number(p.birth_date.slice(0, 4))}` : "no birth date";
  const stopAge = ageOn(p.birth_date, p.retirement_date);
  const work = p.retirement_date
    ? `stops work${stopAge === null ? "" : ` at ${stopAge}`}`
    : "already retired";
  const place = s.location ? `, ${placeTitle(s.location)}` : "";
  return `${who}: ${p.name || "no name"}, ${age}, ${work}, plan to ${p.life_expectancy}${place}`;
}

/** Last step: Create plan first (sticky on a phone), a checklist naming each step, what is still
 * unfinished (warnings, not blockers), the server's validation paths when a create failed, and
 * the full plan summary folded. */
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
  const s = scenario;
  const people: [string, PersonPlan][] = [["You", s.taxpayer]];
  if (s.spouse) people.push(["Your spouse", s.spouse]);
  const total = s.accounts.reduce((n, p) => n + accountBalance(p), 0);
  const wages = people.reduce((n, [, p]) => n + Number(p.wages || 0), 0);
  const noSs = people.filter(([, p]) => !p.social_security).map(([who]) => who);
  const n = s.accounts.length;
  return (
    <div className="wizard-review">
      <p>
        <strong>Ready to create “{s.name.trim() || "New plan"}”</strong>
      </p>
      <ul aria-label="Ready to create" className="ready-list">
        {people.map(([who, p]) => (
          <ReadyLine
            key={who}
            ok={!!p.birth_date}
            text={personLine(who, p, s)}
            step={0}
            goTo={goTo}
          />
        ))}
        <ReadyLine
          ok={n > 0}
          text={
            n > 0
              ? `Savings: ${n} account${n === 1 ? "" : "s"}, ${money(total)}`
              : "Savings: no accounts entered"
          }
          step={1}
          goTo={goTo}
        />
        <ReadyLine
          ok={noSs.length === 0}
          text={
            `Income: ${wages > 0 ? `wages ${money(wages)} a year` : "no wages"}, ` +
            (noSs.length === 0
              ? "Social Security entered"
              : `Social Security not entered (${noSs.join(", ").toLowerCase()})`)
          }
          step={2}
          goTo={goTo}
        />
        <ReadyLine
          ok
          text={`Spending: ${money(Number(s.spending.annual))} a year + health costs`}
          step={3}
          goTo={goTo}
        />
        <ReadyLine
          ok
          text={`Markets: ${middleMarket(s, blank) ? "middle of the road" : "your own numbers"}`}
          step={4}
          goTo={goTo}
        />
      </ul>
      {needed.length > 0 && (
        <div role={tried ? "alert" : undefined} className={tried ? "error" : "notice"}>
          <p>Fill these in first:</p>
          <ul>
            {needed.map((x) => (
              <li key={x.text}>
                {x.text} <GoToStep step={x.step} goTo={goTo} />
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
      <div className="actions wizard-create">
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
      <details className="wizard-full-details">
        <summary>Full details (every input of the new plan)</summary>
        <PlanSummary
          scenario={scenario}
          printable={false}
          canOpen={(id) => STEP_OF_TAB[id] !== undefined}
          onOpenInput={(id) => {
            const step = STEP_OF_TAB[id];
            if (step !== undefined) goTo(step);
          }}
        />
      </details>
    </div>
  );
}

/** The step list: ✓ for a passed step that holds what it asks, "–" for a passed empty one, the
 * current step bold. The links wait while a field is invalid; Back never does. */
function Stepper({
  draft,
  step,
  reached,
  blocked,
  goTo,
}: {
  draft: Scenario;
  step: number;
  reached: number;
  blocked: boolean;
  goTo: (step: number) => void;
}) {
  return (
    <ol className="wizard-steps" aria-label="Steps">
      {WIZARD_STEPS.map((s, i) => {
        const passed = i !== step && i < Math.max(reached, step);
        const state = passed ? (stepFilled(i, draft) ? "done" : "skipped") : undefined;
        return (
          <li key={s.id} className={state} aria-current={i === step ? "step" : undefined}>
            <button
              type="button"
              className="link"
              disabled={blocked && i !== step}
              onClick={() => goTo(i)}
            >
              {s.title}
            </button>
            {i === step && <span className="visually-hidden"> (current step)</span>}
            {state && <span className="visually-hidden"> ({state})</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** The guided new-plan page (`#/new`). The draft lives in state and sessionStorage (a reload keeps
 * it) and, once step 1 is done, on the server (owner decision D2), so it survives a closed tab and
 * home offers "Finish your new plan". Create or Cancel deletes it. */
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
  const [fromBrowser] = useState(() => edited !== null);
  // The server's copy, read only when this browser has none (a closed tab, another device).
  const stored = useQuery({
    queryKey: ["wizard-draft"],
    queryFn: getWizardDraft,
    enabled: !fromBrowser,
    retry: false,
  });
  const [adopted, setAdopted] = useState(fromBrowser);
  // A draft found when the page opened: say so, and offer a fresh start.
  const [restored, setRestored] = useState(fromBrowser);
  const blank = useMemo(() => (sample.data ? blankDraft(sample.data) : null), [sample.data]);
  const draft = edited ?? blank;
  const [step, setStep] = useState(() => Math.min(loadStep(), LAST));
  const [reached, setReached] = useState(step);
  const [working, setWorkingState] = useState<Record<Owner, boolean | null>>(() => ({
    taxpayer: workingOf(edited?.taxpayer ?? null),
    spouse: workingOf(edited?.spouse ?? null),
  }));
  const phone = useMediaQuery(PHONE_QUERY);
  const blocked = useNumberBlocked();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const finished = useRef(false); // created or cancelled: the draft must not be written again
  // The server holds this draft (written once step 1 was passed, or it was resumed).
  const onServer = useRef(fromBrowser);
  const [serverError, setServerError] = useState<Error | null>(null);
  // The `updated_at` of the server copy this draft continues; every write names it, so a tab
  // reopened after another one moved the draft on is refused instead of overwriting it.
  const stamp = useRef<string | null>(fromBrowser ? loadStamp() : null);
  const [conflict, setConflict] = useState(false);
  const remember = (d: WizardDraft | null) => {
    stamp.current = d?.updated_at ?? null;
    saveStamp(stamp.current);
  };
  // One write at a time, each naming the stamp the one before it got back: two in flight would
  // both name the same stamp, and the second would be refused as if another tab had written.
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const putInTurn = (s: Scenario, at: number) => {
    const next = writes.current
      .then(() => putWizardDraft(s, at, stamp.current))
      .then((d) => {
        remember(d);
        return d;
      });
    writes.current = next.catch(() => undefined);
    return next;
  };
  const adoptServerCopy = (d: WizardDraft) => {
    const s = Math.min(Math.max(d.step, 0), LAST);
    setDraft(d.scenario);
    setStep(s);
    setReached(s);
    setWorkingState({
      taxpayer: workingOf(d.scenario.taxpayer),
      spouse: workingOf(d.scenario.spouse),
    });
    setRestored(true);
    onServer.current = true;
    remember(d);
  };

  useEffect(() => {
    if (adopted || stored.isPending) return;
    /* eslint-disable react-hooks/set-state-in-effect -- adopt the server's copy once it arrives */
    if (stored.data) adoptServerCopy(stored.data);
    setAdopted(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adoptServerCopy only sets state
  }, [adopted, stored.isPending, stored.data]);

  useEffect(() => {
    // An untouched blank draft is not stored, so reopening it later is not "an unfinished plan".
    if (draft && adopted && !finished.current && (edited !== null || step > 0))
      saveDraft(draft, step);
  }, [draft, edited, step, adopted]);
  useEffect(() => {
    // The server copy starts once step 1 is passed; later edits follow it, a moment after typing.
    if (!draft || !adopted || conflict || finished.current || !(step > 0 || onServer.current))
      return;
    const t = setTimeout(() => {
      if (finished.current) return;
      onServer.current = true;
      putInTurn(draft, step)
        .then(() => {
          setServerError(null);
          void client.invalidateQueries({ queryKey: ["wizard-draft"] });
        })
        .catch((e: Error) => {
          if (e instanceof ApiError && e.status === 409) setConflict(true);
          else setServerError(e);
        });
    }, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- putInTurn reads refs only
  }, [draft, step, adopted, conflict, client]);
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

  const forgetServerDraft = async () => {
    await writes.current; // a write still queued must not bring the draft back after the delete
    await deleteWizardDraft().catch(() => undefined);
    onServer.current = false;
    stamp.current = null;
    await client.invalidateQueries({ queryKey: ["wizard-draft"] });
  };

  const create = useMutation({
    mutationFn: (s: Scenario) => createPlan(s.name.trim() || "New plan", s),
    onSuccess: async (plan) => {
      finished.current = true;
      clearDraft();
      await forgetServerDraft();
      await client.invalidateQueries({ queryKey: ["plans"] });
      onCreated?.(plan.id);
    },
  });

  const later = useMutation({
    mutationFn: ({ s, at }: { s: Scenario; at: number }) => putInTurn(s, at),
    onSuccess: async () => {
      finished.current = true;
      clearDraft(); // the server copy is the one home offers to finish
      await client.invalidateQueries({ queryKey: ["wizard-draft"] });
      onCancel();
    },
  });

  // Another tab or device moved the draft on: take its copy, or keep this one over it.
  const takeSavedCopy = async () => {
    const d = await getWizardDraft().catch(() => null);
    if (d) adoptServerCopy(d);
    else remember(null);
    setConflict(false);
  };
  const keepThisCopy = async () => {
    remember(await getWizardDraft().catch(() => null));
    setConflict(false);
  };

  const goTo = (i: number) => {
    setStep(i);
    setReached((r) => Math.max(r, i));
  };

  const startOver = () => {
    clearDraft();
    void forgetServerDraft();
    setDraft(null);
    setStep(0);
    setReached(0);
    setWorkingState({ taxpayer: null, spouse: null });
    setSettled(null);
    setRestored(false);
  };

  const cancel = () => {
    const entered = edited !== null || step > 0 || onServer.current;
    if (entered && !window.confirm(DELETE_UNFINISHED)) return;
    finished.current = true;
    clearDraft();
    if (!entered) {
      onCancel();
      return;
    }
    void forgetServerDraft().then(onCancel);
  };

  if (!draft || !adopted) {
    return sample.error ? (
      <p role="alert" className="error">
        Could not load the starting values: {plainError(sample.error)}
      </p>
    ) : (
      <p>Loading…</p>
    );
  }

  const set = (patch: Partial<Scenario>) => setDraft({ ...draft, ...patch });
  const setWorking = (owner: Owner, on: boolean) => setWorkingState((w) => ({ ...w, [owner]: on }));
  const current = WIZARD_STEPS[step];
  const progress = `Step ${step + 1} of ${WIZARD_STEPS.length} · ${current.title}`;
  const stepper = (
    <Stepper draft={draft} step={step} reached={reached} blocked={blocked} goTo={goTo} />
  );
  return (
    <div className="wizard">
      <div className="wizard-head">
        <h2 className="page-title">New plan</h2>
        <span id="wizard-progress-text">{progress}</span>
      </div>
      <progress max={WIZARD_STEPS.length} value={step + 1} aria-labelledby="wizard-progress-text" />
      {step === 0 && (
        <p className="muted">
          About 5 minutes. After this first step your answers are saved on your server as you go, so
          you can finish later. Returns, inflation, spending and the plan-until age start from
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
      {conflict && (
        <div className="notice" role="alert">
          <p>
            This unfinished plan was changed in another tab or window since this one was opened.
            Nothing here has been saved over it.
          </p>
          <button type="button" onClick={() => void takeSavedCopy()}>
            Use the saved copy
          </button>{" "}
          <button type="button" className="secondary" onClick={() => void keepThisCopy()}>
            Keep this one instead
          </button>
        </div>
      )}
      {serverError && (
        <p className="notice" role="status">
          Could not save the unfinished plan on your server ({plainError(serverError)}); it stays in
          this browser for now.
        </p>
      )}
      {phone ? (
        <PhoneFold className="wizard-steps-fold" summary={`${progress} ▾`}>
          {stepper}
        </PhoneFold>
      ) : (
        stepper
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
            goTo={goTo}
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
            <StepBody
              id={current.id}
              scenario={draft}
              blank={blank}
              set={set}
              goTo={goTo}
              working={working}
              setWorking={setWorking}
            />
          </form>
        )}
      </section>
      <BlockedNote what="Moving on" />
      {later.error && (
        <p role="alert" className="error">
          Could not save the unfinished plan: {plainError(later.error)}
        </p>
      )}
      <div className="actions wizard-nav">
        {step > 0 && (
          <button type="button" className="secondary" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
        {step < LAST && (
          <button
            type="button"
            className="wizard-continue"
            disabled={blocked}
            onClick={() => goTo(step + 1)}
          >
            Continue <span aria-hidden="true">→</span>
          </button>
        )}
      </div>
      <p className="wizard-later">
        <button
          type="button"
          className="link"
          disabled={later.isPending}
          onClick={() => later.mutate({ s: draft, at: step })}
        >
          Save and finish later
        </button>
        {" · "}
        <button type="button" className="link" onClick={cancel}>
          Cancel
        </button>
      </p>
    </div>
  );
}
