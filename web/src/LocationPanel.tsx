import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  compareTimelines,
  listLocations,
  type HomePlan,
  type LocationProfile,
  type LocationSegment,
  type MortgagePlan,
  type MortgagePolicy,
  type PropertyPlan,
  type Scenario,
  type TimelineCandidate,
  type TimelineRow,
} from "./api";
import { BUCKET_LABEL, BUCKETS, budgetBuckets, type Bucket } from "./costBuckets";
import CostNotices from "./CostNotices";
import { effectiveTimeline, housingNotices, planEnd } from "./costWarnings";
import Explainer from "./Explainer";
import { Check, Field, MoneyBox, MoneyInput, PercentBox } from "./FormFields";
import { isAmount, money } from "./format";
import HelpTip from "./HelpTip";
import { calcPayment, paymentMismatch } from "./mortgageMath";
import NumberInput from "./NumberInput";
import PageAnswer from "./PageAnswer";
import PhoneCards from "./PhoneCards";
import { blockedLabel, placeTitle } from "./placeLabels";
import PlaceCard from "./PlaceCard";
import { libraryHref, takeAddPlace } from "./placesRoute";
import RepeatingList, { AddDrawer } from "./RepeatingList";
import WhereYouLive, {
  homeAway,
  PlacePicker,
  placeIdAt,
  planPlaces,
  sortedEntries,
  stretches,
  YearField,
  yearsText,
} from "./WhereYouLive";
import { cell, colHead, row, rowgroup, rowHead, stackTable } from "./stackTable";
import { Collapsible } from "./Tabs";

const UNDO_MS = 5000;

const POLICIES: [MortgagePolicy, string][] = [
  ["keep", "Keep (contract payments)"],
  ["accelerate", "Accelerate: extra principal each month"],
  ["payoff", "Pay off in one sum in a chosen year"],
];

/** A mortgage being filled in: the months left may still be blank. */
type MortgageDraft = Omit<MortgagePlan, "remaining_months"> & { remaining_months: number | null };

/** A new mortgage starts with its loan figures empty (input-screens.md §14), never a sample loan. */
const NEW_MORTGAGE: MortgageDraft = {
  balance: "",
  annual_rate: "",
  monthly_payment: "",
  remaining_months: null,
  escrow_annual: "0.00",
  escrow_property_tax: "0.00",
  policy: "keep",
};

/** The mortgage to add, or null while a loan figure is missing. */
function mortgageOf(d: MortgageDraft): MortgagePlan | null {
  const months = d.remaining_months;
  if (months === null || !Number.isInteger(months) || months < 1) return null;
  if (![d.balance, d.annual_rate, d.monthly_payment].every(isAmount)) return null;
  return { ...d, remaining_months: months };
}

export function nameOf(p: LocationProfile | undefined, id: string): string {
  return p ? p.name || p.id : id;
}

export function locationsSummary(scenario: Scenario): string {
  const profiles = scenario.locations ?? [];
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
  const t = scenario.location_timeline ?? [];
  const n = `${profiles.length} place${profiles.length === 1 ? "" : "s"}`;
  if (!profiles.length && !scenario.location) return "No places (US federal tax only)";
  if (!t.length)
    return scenario.location
      ? `${n}; ${nameOf(scenario.location, scenario.location.id)} from ${scenario.start_year} onward`
      : `${n}; no place to live chosen (US federal tax only)`;
  return `${n}; ${t.map((s, i) => `${nameOf(byId[s.location_id], s.location_id)} from ${s.start_year}${i + 1 === t.length ? " onward" : ""}`).join(", then ")}`;
}

export function mortgageSummary(m: MortgagePlan | null | undefined): string {
  if (!m) return "No mortgage";
  const policy =
    POLICIES.find(([k]) => k === m.policy)?.[1]
      .split(/[:(]/)[0]
      .trim() ?? m.policy;
  return `${money(Number(m.balance))} at ${(Number(m.annual_rate) * 100).toFixed(2)}%, ${m.remaining_months} months left, ${policy}${m.policy === "payoff" && m.payoff_year ? ` in ${m.payoff_year}` : ""}`;
}

/** Where the household lives in the start year: a saved entry from then, else the plan's
 * location, else the first entry; "" when there is no place at all. */
export function nowPlaceId(scenario: Scenario): string {
  const t = scenario.location_timeline ?? [];
  if (t.length && t[0].start_year <= scenario.start_year) return t[0].location_id;
  return scenario.location?.id ?? t[0]?.location_id ?? "";
}

/** The place a new home or property starts at: where you live now, when it is one of `places`;
 * else none (the user picks). Never whichever place happens to be listed first. */
function newItemPlace(scenario: Scenario, places: LocationProfile[]): string {
  const now = nowPlaceId(scenario);
  return places.some((p) => p.id === now) ? now : "";
}

/** The year a suggested move starts: the first full year after the first retirement (a
 * retirement on January 1 makes that year full), at least the year after the start year and at
 * most the plan's last year. Never a fixed calendar year. */
export function suggestedMoveYear(scenario: Scenario): number {
  const people = [scenario.taxpayer, ...(scenario.spouse ? [scenario.spouse] : [])];
  const retired = people.flatMap((p) => {
    const d = p.retirement_date ?? "";
    if (!/^\d{4}-\d{2}-\d{2}/.test(d)) return [];
    const y = Number(d.slice(0, 4));
    return [d.slice(5, 10) === "01-01" ? y : y + 1];
  });
  const first = scenario.start_year + 1;
  const year = Math.max(first, retired.length ? Math.min(...retired) : first);
  const end = planEnd(scenario);
  return end === undefined ? year : Math.min(year, end);
}

/** "You live here 2026 – 2030, 2040 onward." under the home's place (locations-ui.md §2.8). */
function livesHere(scenario: Scenario, home: HomePlan): string {
  const here = stretches(scenario, (y) =>
    placeIdAt(scenario, y) === home.location_id ? "here" : null,
  );
  return here.length
    ? `You live here ${here.map(yearsText).join(", ")}.`
    : "You don't live here in this plan.";
}

function homeSummary(scenario: Scenario): string {
  const h = scenario.home;
  if (!h) return "No home entered";
  const p = planPlaces(scenario).find((x) => x.id === h.location_id);
  return `${money(Number(h.value))} at ${nameOf(p, h.location_id)}`;
}

/** Where you live (locations-ui.md §2.1): Now and the moves, then the plan's places, then the
 * options that apply (domicile, exchange rates), then how this works. */
export function LocationsSection({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const library = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const profiles = scenario.locations ?? [];
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
  const [pick, setPick] = useState("");
  const [removed, setRemoved] = useState<{ prior: LocationProfile[]; text: string } | null>(null);
  useEffect(() => {
    if (removed === null) return;
    const t = setTimeout(() => setRemoved(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [removed]);
  // "Use in my plan" in the library opens this tab with `add_place`: add that place (once).
  const asked = useRef<string | null>(null);
  const [added, setAdded] = useState<{ id: string; text: string; found: boolean } | null>(null);
  const [moveTo, setMoveTo] = useState<{ placeId: string; n: number } | null>(null);
  useEffect(() => {
    asked.current ??= takeAddPlace();
    const id = asked.current;
    if (id === null || !library.data) return;
    asked.current = null;
    const e = library.data.find((x) => x.profile.id === id);
    if (!e) {
      setAdded({ id, text: "That place is no longer in the library.", found: false });
      return;
    }
    const title = placeTitle(e.profile);
    if (planPlaces(scenario).some((p) => p.id === id)) {
      setAdded({ id, text: `${title} is already in this plan.`, found: true });
      return;
    }
    setAdded({ id, text: `${title} added.`, found: true });
    onChange({ ...scenario, locations: [...profiles, e.profile] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once the library has loaded
  }, [library.data]);
  const setProfile = (p: LocationProfile) =>
    onChange({ ...scenario, locations: profiles.map((x) => (x.id === p.id ? p : x)) });
  const fx = scenario.assumptions.fx ?? {};
  const setFx = (c: string, text: string) =>
    onChange({ ...scenario, assumptions: { ...scenario.assumptions, fx: { ...fx, [c]: text } } });
  // An empty rate shows on its place's card, unfolded, and stays there while it is typed in
  // (moving it into More options mid-typing would take the focus away).
  const currencies = Array.from(new Set(planPlaces(scenario).map((p) => p.currency ?? "USD")));
  const [onCard, setOnCard] = useState<string[]>([]);
  const missing = currencies.filter(
    (c) => c !== "USD" && !String(fx[c] ?? "").trim() && !onCard.includes(c),
  );
  if (missing.length) setOnCard([...onCard, ...missing]);
  const cardFx = (c: string | undefined) => !!c && (onCard.includes(c) || missing.includes(c));
  const folded = currencies.filter((c) => c !== "USD" && !cardFx(c));
  // The domicile only matters once a move leaves the first place (or when one is already set).
  const lived = new Set(effectiveTimeline(scenario).map((x) => x.location_id));
  const showDomicile = lived.size > 1 || !!scenario.domicile_state_id;
  const domicile = planPlaces(scenario).find((p) => p.id === scenario.domicile_state_id);
  const more = [
    showDomicile
      ? `A state still taxes you after you leave: ${scenario.domicile_state_id ? nameOf(domicile, scenario.domicile_state_id) : "none"}`
      : null,
    ...folded.map((c) => `Exchange rate: 1 ${c} = $${fx[c]}`),
  ].filter((x) => x !== null);

  return (
    <Collapsible id="locations" title="Where you live" summary={locationsSummary(scenario)}>
      <p className="muted tab-intro">Your tax and health costs follow where you live each year.</p>
      <WhereYouLive
        scenario={scenario}
        library={(library.data ?? []).map((e) => e.profile)}
        onChange={onChange}
        moveTo={moveTo}
      />
      {added && (
        <p className="muted undo-toast" role="status">
          {added.text}{" "}
          {added.found && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setMoveTo({ placeId: added.id, n: (moveTo?.n ?? 0) + 1 });
                setAdded(null);
              }}
            >
              Add a move there
            </button>
          )}
        </p>
      )}
      <h3>Places in this plan</h3>
      <ul className="profiles">
        {profiles.map((p) => (
          <li key={p.id}>
            <PlaceCard
              scenario={scenario}
              profile={p}
              library={library.data?.find((e) => e.profile.id === p.id)}
              fxShown={!!p.currency && cardFx(p.currency)}
              fx={p.currency ? fx[p.currency] : undefined}
              onFx={(text) => setFx(p.currency!, text)}
              onChange={setProfile}
              onRemove={() => {
                setRemoved({ prior: profiles, text: `${placeTitle(p)} removed from this plan.` });
                onChange({ ...scenario, locations: profiles.filter((x) => x.id !== p.id) });
              }}
            />
          </li>
        ))}
      </ul>
      {removed && (
        <p className="muted undo-toast" role="status">
          {removed.text}{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              onChange({ ...scenario, locations: removed.prior });
              setRemoved(null);
            }}
          >
            Undo
          </button>
        </p>
      )}
      <div className="row">
        <Field label="Add a place from the library" help="location.add_profile">
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose…</option>
            {(library.data ?? [])
              .filter((e) => !byId[e.profile.id])
              .map((e) => (
                <option key={e.profile.id} value={e.profile.id}>
                  {e.profile.name || e.profile.id}
                </option>
              ))}
          </select>
        </Field>
        <button
          type="button"
          disabled={!pick}
          onClick={() => {
            const e = library.data?.find((x) => x.profile.id === pick);
            if (e) onChange({ ...scenario, locations: [...profiles, e.profile] });
            setPick("");
          }}
        >
          Add to plan
        </button>
      </div>
      <p className="muted">
        <a href={libraryHref()}>Find or make a place in the Places library</a>
      </p>

      {more.length > 0 && (
        <details className="fold more-options">
          <summary>
            More options <span className="muted small">{more.join(" · ")}</span>
          </summary>
          {showDomicile && (
            <>
              <Field label="A state that still taxes you after you leave" help="domicile_state">
                <select
                  value={scenario.domicile_state_id ?? ""}
                  onChange={(e) =>
                    onChange({ ...scenario, domicile_state_id: e.target.value || null })
                  }
                >
                  <option value="">None</option>
                  {planPlaces(scenario)
                    .filter((p) => p.us_resident)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {nameOf(p, p.id)}
                      </option>
                    ))}
                </select>
              </Field>
              <p className="muted help">
                The state that keeps taxing you as a resident, even abroad.
              </p>
            </>
          )}
          {folded.map((c) => (
            <Field key={c} label={`Exchange rate: 1 ${c} = $`} help="assumptions.fx">
              <NumberInput
                step={0.0001}
                aria-label={`US dollars per ${c}`}
                value={fx[c]}
                onValue={(_, text) => setFx(c, text)}
              />
            </Field>
          ))}
        </details>
      )}
      <Explainer id="locations" />
    </Collapsible>
  );
}

/** Mortgage (payments, escrow, payoff policy) and the home for property taxes; each block
 * collapses to a summary line. */
export function MortgageSection({
  scenario,
  onChange,
  onOpenMoves,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  /** Opens the Where you live tab (where a move sells the home). */
  onOpenMoves?: () => void;
}) {
  const places = planPlaces(scenario);
  const placeOf = (id: string) => places.find((p) => p.id === id);
  const m = scenario.mortgage ?? null;
  const setM = (next: Partial<MortgageDraft>) =>
    m &&
    onChange({
      ...scenario,
      mortgage: { ...m, ...next, remaining_months: next.remaining_months ?? m.remaining_months },
    });
  // A new mortgage or home is a draft until its Add button (nothing is written before).
  const [newM, setNewM] = useState<MortgageDraft | null>(null);
  const [newHome, setNewHome] = useState<HomePlan | null>(null);
  return (
    <>
      <p className="muted tab-intro" data-testid="housing-guide">
        What the planner charges here: mortgage payments, escrow, and property tax on your home and
        other properties. Insurance outside escrow, HOA and upkeep are not modelled: put them in
        your yearly spending.
      </p>
      <Explainer id="housing" />
      <CostNotices notices={housingNotices(scenario)} />
      <Collapsible id="mortgage" title="Mortgage" summary={mortgageSummary(m)}>
        {m === null ? (
          <button type="button" className="secondary" onClick={() => setNewM(NEW_MORTGAGE)}>
            Add a mortgage
          </button>
        ) : (
          <>
            <MortgageFields m={m} setM={setM} accounts={scenario.accounts} />
            <button
              type="button"
              className="secondary"
              onClick={() => onChange({ ...scenario, mortgage: null })}
            >
              Remove mortgage
            </button>
          </>
        )}
        {newM && (
          <AddDrawer
            title="New mortgage"
            addText="Add mortgage"
            canAdd={mortgageOf(newM) !== null}
            onCancel={() => setNewM(null)}
            onAdd={() => {
              onChange({ ...scenario, mortgage: mortgageOf(newM) });
              setNewM(null);
            }}
          >
            <MortgageFields
              m={newM}
              setM={(next) => setNewM({ ...newM, ...next })}
              accounts={scenario.accounts}
            />
          </AddDrawer>
        )}
      </Collapsible>
      <Collapsible id="home" title="Home (property taxes)" summary={homeSummary(scenario)}>
        {scenario.home ? (
          <>
            <div className="row">
              <HomeFields
                home={scenario.home}
                places={places}
                scenario={scenario}
                onSet={(next) => onChange({ ...scenario, home: { ...scenario.home!, ...next } })}
              />
              <button
                type="button"
                className="secondary"
                onClick={() => onChange({ ...scenario, home: null })}
              >
                Remove home
              </button>
            </div>
            {homeAway(scenario).map((r) => (
              <p key={r.from} className="muted help home-away">
                {yearsText(r)} you live in {nameOf(placeOf(r.key), r.key)}:{" "}
                {nameOf(placeOf(scenario.home!.location_id), scenario.home!.location_id)} property
                tax is still charged.
                {onOpenMoves && (
                  <>
                    {" "}
                    <button type="button" className="link" onClick={onOpenMoves}>
                      Sell it on your move ›
                    </button>
                  </>
                )}
              </p>
            ))}
            <SaleFields
              scenario={scenario}
              x={scenario.home}
              name="Home"
              collapseId="home-sale"
              home
              onSet={(next) => onChange({ ...scenario, home: { ...scenario.home!, ...next } })}
            />
          </>
        ) : (
          <button
            type="button"
            className="secondary"
            disabled={places.length === 0}
            onClick={() => setNewHome({ value: "", location_id: newItemPlace(scenario, places) })}
          >
            Add a home
          </button>
        )}
        {newHome && (
          <AddDrawer
            title="New home"
            addText="Add home"
            canAdd={isAmount(newHome.value) && places.some((p) => p.id === newHome.location_id)}
            onCancel={() => setNewHome(null)}
            onAdd={() => {
              onChange({ ...scenario, home: newHome });
              setNewHome(null);
            }}
          >
            <div className="row">
              <HomeFields
                home={newHome}
                places={places}
                scenario={scenario}
                onSet={(next) => setNewHome({ ...newHome, ...next })}
              />
            </div>
          </AddDrawer>
        )}
      </Collapsible>
      <PropertiesBlock scenario={scenario} onChange={onChange} />
    </>
  );
}

/** The payment worked out from balance, rate and months left (offered, never filled in silently),
 * and a note when the entered payment does not pay the loan off in those months. */
function PaymentHint({
  m,
  setM,
}: {
  m: MortgageDraft;
  setM: (next: Partial<MortgageDraft>) => void;
}) {
  const balance = Number(m.balance);
  const rate = Number(m.annual_rate);
  const months = m.remaining_months ?? 0;
  const calc = calcPayment(balance, rate, months);
  if (calc === null || !isAmount(m.balance)) return null;
  const rounded = Math.round(calc * 100) / 100;
  const entered = Number(m.monthly_payment);
  const mismatch = entered > 0 ? paymentMismatch(balance, rate, entered, months) : null;
  return (
    <>
      {rounded !== entered && (
        <p className="muted help" data-testid="mortgage-calculated">
          Calculated payment for {months} months: $
          {rounded.toLocaleString("en-US", { minimumFractionDigits: 2 })} a month.{" "}
          <button
            type="button"
            className="link"
            onClick={() => setM({ monthly_payment: rounded.toFixed(2) })}
          >
            Use it
          </button>
        </p>
      )}
      {mismatch && (
        <p className="field-error" role="status">
          {mismatch}
        </p>
      )}
    </>
  );
}

/** A mortgage's own fields (payments, escrow, policy): an existing one's, or a new draft's. */
function MortgageFields({
  m,
  setM,
  accounts,
}: {
  m: MortgageDraft;
  setM: (next: Partial<MortgageDraft>) => void;
  accounts: Scenario["accounts"];
}) {
  return (
    <>
      <div className="row">
        <MoneyInput
          label="Balance owed"
          help="mortgage.balance"
          value={m.balance}
          onChange={(v) => setM({ balance: v })}
        />
        <Field label="Annual rate (%)" help="mortgage.annual_rate">
          <PercentBox min={0} value={m.annual_rate} onChange={(v) => setM({ annual_rate: v })} />
        </Field>
        <MoneyInput
          label="Monthly payment (P&I)"
          help="mortgage.monthly_payment"
          per="mo"
          value={m.monthly_payment ?? ""}
          onChange={(v) => setM({ monthly_payment: v })}
        />
        <Field label="Months left" help="mortgage.remaining_months">
          <NumberInput
            inputMode="numeric"
            value={m.remaining_months ?? ""}
            onValue={(n) => setM({ remaining_months: n })}
          />
        </Field>
        <MoneyInput
          label="Yearly escrow total (tax + insurance)"
          help="mortgage.escrow_annual"
          per="yr"
          value={m.escrow_annual ?? ""}
          onChange={(v) => setM({ escrow_annual: v })}
        />
        <div className="field-part">
          <MoneyInput
            label="Yearly property tax in the escrow"
            help="mortgage.escrow_property_tax"
            per="yr"
            hint="Part of the escrow total, not extra. 0: the planner works it out from the home's location."
            value={m.escrow_property_tax ?? ""}
            onChange={(v) => setM({ escrow_property_tax: v })}
          />
        </div>
      </div>
      <PaymentHint m={m} setM={setM} />
      <div className="row">
        <Field label="Policy" help="mortgage.policy">
          <select
            value={m.policy}
            onChange={(e) => setM({ policy: e.target.value as MortgagePolicy })}
          >
            {POLICIES.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {m.policy === "accelerate" && (
          <Field label="Extra principal a month" help="mortgage.extra_monthly">
            <MoneyBox
              per="mo"
              value={m.extra_monthly}
              onChange={(v) => setM({ extra_monthly: v })}
            />
          </Field>
        )}
        {m.policy === "payoff" && (
          <>
            <Field label="Payoff year" help="mortgage.payoff_year">
              <NumberInput
                inputMode="numeric"
                value={m.payoff_year}
                onValue={(n) => setM({ payoff_year: n })}
              />
            </Field>
            <Field label="Paid from account" help="mortgage.payoff_account">
              <select
                value={m.payoff_account_id ?? ""}
                onChange={(e) => setM({ payoff_account_id: e.target.value })}
              >
                <option value="">Choose…</option>
                {accounts.map((a) => (
                  <option key={a.account.id} value={a.account.id}>
                    {a.account.name || a.account.id}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
      </div>
    </>
  );
}

/** The home's value, assessed ratio and place: the plan's home, or a new draft's. */
function HomeFields({
  home,
  places,
  scenario,
  onSet,
}: {
  home: HomePlan;
  places: LocationProfile[];
  scenario: Scenario;
  onSet: (next: Partial<HomePlan>) => void;
}) {
  return (
    <>
      <MoneyInput
        label="Home value (today's $)"
        help="home.value"
        value={home.value}
        onChange={(v) => onSet({ value: v })}
      />
      <AssessedField
        label="Assessed / market value (%)"
        help="home.assessed_ratio"
        ariaLabel="Home assessed ratio"
        ratio={home.assessed_ratio}
        onRatio={(r) => onSet({ assessed_ratio: r })}
      />
      <Field label="Where is the home?" help="home.location">
        <select
          aria-label="Where is the home?"
          value={home.location_id}
          onChange={(e) => onSet({ location_id: e.target.value })}
        >
          {!places.some((p) => p.id === home.location_id) && (
            <option value={home.location_id}>Choose a place…</option>
          )}
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {nameOf(p, p.id)}
            </option>
          ))}
        </select>
        <span className="muted small">{livesHere(scenario, home)}</span>
      </Field>
    </>
  );
}

function propertiesSummary(scenario: Scenario): string {
  const list = scenario.properties ?? [];
  if (!list.length) return "No other properties";
  const total = list.reduce((sum, x) => sum + Number(x.value), 0);
  return `${list.length} propert${list.length === 1 ? "y" : "ies"}, ${money(total)}`;
}

const toPct = (ratio: string | undefined) =>
  String(Number((Number(ratio ?? "1") * 100).toFixed(2)));

/** Percent entry for an assessed / market ratio (stored as a decimal, 1 = 100%). Keeps its own
 * text while typing and commits only values in (0, 150]. */
function AssessedField({
  label,
  help,
  ariaLabel,
  ratio,
  onRatio,
}: {
  label: string;
  help: string;
  ariaLabel: string;
  ratio: string | undefined;
  onRatio: (r: string) => void;
}) {
  return (
    <Field label={label} help={help}>
      <NumberInput
        step={1}
        min={1}
        max={150}
        strict
        suffix="%"
        aria-label={ariaLabel}
        value={toPct(ratio)}
        onValue={(pct) => onRatio(String(Number((pct / 100).toFixed(4))))}
      />
    </Field>
  );
}

/** Percent entry for a share stored as a decimal (0.06 = 6%). Keeps its own text while typing
 * and commits only values from `min` to `max` percent. */
function PctField({
  label,
  ariaLabel,
  value,
  fallback,
  min,
  max,
  help,
  onValue,
}: {
  label: string;
  ariaLabel: string;
  value: string | undefined;
  fallback: string;
  min: number;
  max: number;
  /** Id of the field's entry in the help registry. */
  help: string;
  onValue: (v: string) => void;
}) {
  const toShown = (v: string | undefined) =>
    String(Number((Number(v ?? fallback) * 100).toFixed(2)));
  return (
    <Field label={label} help={help}>
      <NumberInput
        step={0.5}
        min={min}
        max={max}
        strict
        suffix="%"
        aria-label={ariaLabel}
        value={toShown(value)}
        onValue={(pct) => onValue(String(Number((pct / 100).toFixed(4))))}
      />
    </Field>
  );
}

/** Sale settings shared by the home and a property (they take effect with a "sold in" year). */
function SaleFields({
  scenario,
  x,
  name,
  collapseId,
  home,
  onSet,
}: {
  scenario: Scenario;
  x: HomePlan | PropertyPlan;
  name: string;
  collapseId: string;
  home: boolean;
  onSet: (next: Partial<HomePlan & PropertyPlan>) => void;
}) {
  const sinks = scenario.accounts.filter((a) => ["taxable", "cash"].includes(a.account.kind));
  return (
    <Collapsible
      id={collapseId}
      title={`${name}: sale`}
      defaultOpen={false}
      summary={
        x.sold_year
          ? `Sold in ${x.sold_year}, ${Number(x.selling_cost_pct ?? "0.06") * 100}% costs`
          : "Not sold"
      }
    >
      <div className="row">
        <Field label="Cost basis (today's $, blank: value)" help="sale.basis">
          <MoneyBox
            nullable
            aria-label={`${name} cost basis`}
            value={x.purchase_basis}
            onChange={(v) => onSet({ purchase_basis: v === "" ? null : v })}
          />
        </Field>
        <PctField
          label="Selling costs (%)"
          ariaLabel={`${name} selling costs`}
          value={x.selling_cost_pct}
          fallback="0.06"
          min={0}
          max={20}
          help="sale.costs"
          onValue={(v) => onSet({ selling_cost_pct: v })}
        />
        {sinks.length > 0 && (
          <Check
            label="Reinvest the proceeds (off: they are spent in the year of the sale)"
            help="sale.proceeds"
            checked={!!x.sale_proceeds_to}
            onChange={(on) =>
              onSet({
                sale_proceeds_to: on ? (x.sale_proceeds_to ?? sinks[0].account.id) : null,
              })
            }
          />
        )}
        {x.sale_proceeds_to && (
          <Field label="Reinvest proceeds in">
            <select
              aria-label={`${name} proceeds account`}
              value={x.sale_proceeds_to}
              onChange={(e) => onSet({ sale_proceeds_to: e.target.value })}
            >
              {sinks.map((a) => (
                <option key={a.account.id} value={a.account.id}>
                  {a.account.name || a.account.id}
                </option>
              ))}
            </select>
          </Field>
        )}
        {x.sale_proceeds_to && (
          <PctField
            label="Share reinvested (%)"
            ariaLabel={`${name} share reinvested`}
            value={x.sale_reinvest_pct}
            fallback="1"
            min={0}
            max={100}
            help="sale.reinvest_pct"
            onValue={(v) => onSet({ sale_reinvest_pct: v })}
          />
        )}
        {home && (
          <Field label="Sold in (blank: never)" help="sale.sold_year">
            <NumberInput
              nullable
              inputMode="numeric"
              aria-label={`${name} sold year`}
              value={x.sold_year}
              onValue={(n) => onSet({ sold_year: n })}
            />
          </Field>
        )}
        {home && (
          <Check
            label="Primary residence"
            help="sale.primary"
            checked={(x as HomePlan).primary_residence ?? true}
            onChange={(on) => onSet({ primary_residence: on })}
          />
        )}
      </div>
      <p className="help">
        Takes effect with a &quot;sold in&quot; year. The net proceeds are spent in that year unless
        you choose an account to reinvest them in.{" "}
        <HelpTip id="properties.sale" label={`${name} sale`} />
      </p>
    </Collapsible>
  );
}

/** Rental settings of a property (they take effect while "Rented out" is on and rent is above 0). */
function RentalFields({
  x,
  name,
  collapseId,
  onSet,
}: {
  x: PropertyPlan;
  name: string;
  collapseId: string;
  onSet: (next: Partial<PropertyPlan>) => void;
}) {
  const rent = Number(x.monthly_rent ?? "0");
  return (
    <Collapsible
      id={collapseId}
      title={`${name}: rental`}
      summary={x.rented && rent > 0 ? `${money(rent)} a month` : "No rental income"}
    >
      <div className="row">
        <Field label="Monthly rent (today's $)" help="rental.rent">
          <MoneyBox
            per="mo"
            aria-label={`${name} monthly rent`}
            value={x.monthly_rent ?? "0"}
            onChange={(v) => onSet({ monthly_rent: v })}
          />
        </Field>
        <Field label="Rent growth (%, blank: inflation)" help="rental.growth">
          <PercentBox
            nullable
            aria-label={`${name} rent growth`}
            value={x.rent_growth}
            onChange={(v) => onSet({ rent_growth: v === "" ? null : v })}
          />
        </Field>
        <PctField
          label="Vacancy (%)"
          ariaLabel={`${name} vacancy`}
          value={x.vacancy_pct}
          fallback="0.05"
          min={0}
          max={100}
          help="rental.vacancy"
          onValue={(v) => onSet({ vacancy_pct: v })}
        />
        <Field label="Expenses a year (today's $)" help="rental.expenses">
          <MoneyBox
            per="yr"
            aria-label={`${name} rental expenses`}
            value={x.rental_expenses_annual ?? "0"}
            onChange={(v) => onSet({ rental_expenses_annual: v })}
          />
        </Field>
        <Field label="Depreciate" help="rental.depreciate">
          <input
            type="checkbox"
            aria-label={`${name} depreciate`}
            checked={x.depreciate ?? true}
            onChange={(e) => onSet({ depreciate: e.target.checked })}
          />
        </Field>
        <Field label="Depreciable basis (blank: 80%)" help="rental.basis">
          <MoneyBox
            nullable
            aria-label={`${name} depreciable basis`}
            value={x.depreciable_basis}
            onChange={(v) => onSet({ depreciable_basis: v === "" ? null : v })}
          />
        </Field>
      </div>
      <p className="help">
        Needs &quot;Rented out&quot; on and rent above 0.{" "}
        <HelpTip id="properties.rental" label={`${name} rental`} />
      </p>
    </Collapsible>
  );
}

function PropertiesBlock({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const profiles = planPlaces(scenario);
  const list = scenario.properties ?? [];
  const setList = (properties: PropertyPlan[]) => onChange({ ...scenario, properties });
  const freshId = () => {
    let n = list.length + 1;
    while (list.some((x) => x.id === `property-${n}`)) n += 1;
    return n;
  };
  const locationName = (x: PropertyPlan) => {
    const p = profiles.find((q) => q.id === x.location_id);
    return p ? nameOf(p, p.id) : x.location_id;
  };
  return (
    <Collapsible
      id="properties"
      title="Other properties (property taxes)"
      summary={propertiesSummary(scenario)}
    >
      <RepeatingList<PropertyPlan>
        label="Other properties"
        noun="property"
        addLabel="Add a property"
        addDisabled={profiles.length === 0}
        items={list}
        onChange={setList}
        itemName={(x, i) => x.label || `Property ${i + 1}`}
        columns={[
          { header: "Name", cell: (x) => x.label },
          { header: "Location", cell: locationName },
          { header: "Market value ($)", cell: (x) => money(Number(x.value)), numeric: true },
          { header: "Rented", cell: (x) => (x.rented ? "Yes" : "No") },
          { header: "Sold in", cell: (x) => x.sold_year ?? "—" },
        ]}
        totals={(all) => [
          "Total",
          null,
          money(all.reduce((sum, x) => sum + Number(x.value), 0)),
          null,
          null,
        ]}
        warn={(x) =>
          !Number.isFinite(Number(x.value)) || Number(x.value) < 0
            ? "The value is not a dollar amount of $0 or more"
            : !profiles.some((p) => p.id === x.location_id)
              ? "Its location is not in this plan"
              : null
        }
        empty="No other properties. Add a rental, lot or second home to tax it and include it in the estate."
        newItem={() => {
          const n = freshId();
          return {
            id: `property-${n}`,
            label: `Property ${n}`,
            location_id: newItemPlace(scenario, profiles),
            value: "",
            growth: null,
            sold_year: null,
            rented: false,
            assessed_ratio: "1",
          };
        }}
        duplicate={(x) => ({
          ...structuredClone(x),
          id: `property-${freshId()}`,
          label: `${x.label} copy`,
        })}
        ready={(x) => isAmount(x.value) && profiles.some((p) => p.id === x.location_id)}
        renderEditor={(x, update, i) => {
          const n = i + 1;
          const set = (next: Partial<PropertyPlan>) => update({ ...x, ...next });
          return (
            <div>
              <div className="row">
                <Field label="Label">
                  <input
                    aria-label={`Property ${n} label`}
                    value={x.label}
                    onChange={(e) => set({ label: e.target.value })}
                  />
                </Field>
                <Field label="Located at" help="properties.location">
                  <select
                    aria-label={`Property ${n} located at`}
                    value={x.location_id}
                    onChange={(e) => set({ location_id: e.target.value })}
                  >
                    {!profiles.some((p) => p.id === x.location_id) && (
                      <option value={x.location_id}>Choose a place…</option>
                    )}
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {nameOf(p, p.id)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Value (today's $)" help="properties.value">
                  <MoneyBox
                    aria-label={`Property ${n} value`}
                    value={x.value}
                    onChange={(v) => set({ value: v })}
                  />
                </Field>
                <Field label="Growth (%, blank: inflation)" help="properties.growth">
                  <PercentBox
                    nullable
                    aria-label={`Property ${n} growth`}
                    value={x.growth}
                    onChange={(v) => set({ growth: v === "" ? null : v })}
                  />
                </Field>
                <AssessedField
                  label="Assessed / market value (%)"
                  help="properties.assessed_ratio"
                  ariaLabel={`Property ${n} assessed ratio`}
                  ratio={x.assessed_ratio}
                  onRatio={(r) => set({ assessed_ratio: r })}
                />
                <Field label="Sold in (blank: never)" help="properties.sold_year">
                  <NumberInput
                    nullable
                    inputMode="numeric"
                    aria-label={`Property ${n} sold year`}
                    value={x.sold_year}
                    onValue={(year) => set({ sold_year: year })}
                  />
                </Field>
                <Field label="Rented out" help="properties.rented">
                  <input
                    type="checkbox"
                    aria-label={`Property ${n} rented`}
                    checked={x.rented ?? false}
                    onChange={(e) => set({ rented: e.target.checked })}
                  />
                </Field>
              </div>
              <SaleFields
                scenario={scenario}
                x={x}
                name={`Property ${n}`}
                collapseId={`property-${x.id}-sale`}
                home={false}
                onSet={set}
              />
              <RentalFields
                x={x}
                name={`Property ${n}`}
                collapseId={`property-${x.id}-rental`}
                onSet={set}
              />
            </div>
          );
        }}
      />
      <p className="help">
        Taxed at its own place&apos;s property-tax rate, wherever you live.{" "}
        <HelpTip id="properties.property_tax" label="Other properties" />
      </p>
    </Collapsible>
  );
}

/** Locations and the mortgage together (the plan page shows them on separate input tabs). */
export function LocationPanel({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  return (
    <fieldset className="strategy" aria-label="Locations and mortgage">
      <legend>Locations and mortgage</legend>
      <LocationsSection scenario={scenario} onChange={onChange} />
      <MortgageSection scenario={scenario} onChange={onChange} />
    </fieldset>
  );
}

function labelOf(t: LocationSegment[], profiles: LocationProfile[]): string {
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
  return t
    .map((s) => `${nameOf(byId[s.location_id], s.location_id)} from ${s.start_year}`)
    .join(", then ");
}

/** Run the same plan under several timelines: US tax, local tax, credits, health, balances. */
/** The timelines side by side in the cost-model rows (results-pages §11): Living, Health care,
 * Housing (property tax and IVIE included), Taxes (US after credit, local, wealth tax), Other,
 * then what is left. Lifetime, nominal. Nothing when no row carries the engine's buckets. */
export function TimelineCostTable({ rows }: { rows: TimelineRow[] }) {
  const cols = rows.map((r) => ({ r, b: r.ran ? budgetBuckets(r.lifetime_budget) : null }));
  if (!cols.some((c) => c.b)) return null;
  const dollars = (c: number | null) => (c == null ? "—" : money(c / 100));
  const lines: [string, (b: Record<Bucket, number>) => number][] = [
    ...BUCKETS.map((k): [string, (b: Record<Bucket, number>) => number] => [
      BUCKET_LABEL[k],
      (b) => b[k],
    ]),
    ["Yearly costs", (b) => BUCKETS.reduce((s, k) => s + b[k], 0)],
  ];
  const left = (r: TimelineRow) =>
    r.after_tax_ending_balance == null
      ? null
      : Math.round(Number(r.after_tax_ending_balance) * 100);
  const lifetimeCost = lines[lines.length - 1]![1];
  // On a phone, one card per timeline, cheapest first; blocked timelines last (§11).
  const cards = [...cols]
    .sort((x, y) => (x.b ? lifetimeCost(x.b) : Infinity) - (y.b ? lifetimeCost(y.b) : Infinity))
    .map(({ r, b }) => ({
      key: r.label,
      title: `${r.label}${r.ran ? "" : " (blocked)"}`,
      lines: [
        ...lines.map(([label, get]): [string, string] => [label, dollars(b ? get(b) : null)]),
        ["Left at the end, after tax", dollars(b ? left(r) : null)] as [string, string],
      ],
    }));
  return (
    <>
      <PhoneCards
        label="Lifetime costs by place"
        caption="Lifetime costs, nominal dollars"
        cards={cards}
      />
      <div className="table-wrap has-phone-cards">
        <table className="mini compare" aria-label="Lifetime costs by place">
          <caption>Lifetime costs, nominal dollars</caption>
          <thead>
            <tr>
              <th scope="col">Cost</th>
              {cols.map(({ r }) => (
                <th key={r.label} scope="col">
                  {r.label}
                  {!r.ran && <span className="muted small"> (blocked)</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map(([label, get]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {cols.map(({ r, b }) => (
                  <td key={r.label}>{dollars(b ? get(b) : null)}</td>
                ))}
              </tr>
            ))}
            <tr>
              <th scope="row">Left at the end, after tax</th>
              {cols.map(({ r, b }) => (
                <td key={r.label}>{dollars(b ? left(r) : null)}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

/** An option the user built in Compare (locations-ui.md §2.9): move to `placeId` in `year`. */
export interface PlaceOption {
  key: number;
  placeId: string;
  year: number | null;
}

/** The plan's moves under "move to `placeId` in `year`": the saved ones before that year, then
 * the move, which runs onward. It is what the comparison runs and what "Use in my plan" writes. */
export function optionTimeline(s: Scenario, placeId: string, year: number): LocationSegment[] {
  return [
    ...sortedEntries(s)
      .map((e) => e.seg)
      .filter((seg) => seg.start_year < year),
    { location_id: placeId, start_year: year },
  ];
}

function optionYearProblem(s: Scenario, year: number | null): string | null {
  const end = planEnd(s);
  if (
    year === null ||
    !Number.isInteger(year) ||
    year <= s.start_year ||
    (end !== undefined && year > end)
  )
    return `Enter a year from ${s.start_year + 1}${end === undefined ? " on" : ` to ${end}`}.`;
  return null;
}

/** Why an option cannot be compared, or null. */
export function optionProblem(s: Scenario, o: PlaceOption): string | null {
  if (!o.placeId) return "Choose a place.";
  const year = optionYearProblem(s, o.year);
  if (year) return year;
  if (placeIdAt(s, o.year! - 1) === o.placeId)
    return `You already live in ${nameOf(
      planPlaces(s).find((p) => p.id === o.placeId),
      o.placeId,
    )} then.`;
  return null;
}

/** The one suggested option (decision D-L5): a move to the plan's only other place in the first
 * full year after the first retirement. None when there are several others, or none. */
export function defaultOptions(s: Scenario): PlaceOption[] {
  const now = nowPlaceId(s);
  const others = planPlaces(s).filter((p) => p.id !== now);
  if (others.length !== 1) return [];
  const o = { key: 1, placeId: others[0]!.id, year: suggestedMoveYear(s) };
  return optionProblem(s, o) || placeIdAt(s, o.year) === o.placeId ? [] : [o];
}

/** "Stay in McCall" or "McCall, then Sulmona from 2031": the plan's own Now and moves. */
function planText(s: Scenario): string {
  const name = (id: string) =>
    nameOf(
      planPlaces(s).find((p) => p.id === id),
      id,
    );
  const moves = sortedEntries(s).filter((e) => e.seg.start_year > s.start_year);
  const nowId = placeIdAt(s, s.start_year);
  const now = nowId ? name(nowId) : "No place chosen";
  return moves.length
    ? [now, ...moves.map((e) => `${name(e.seg.location_id)} from ${e.seg.start_year}`)].join(
        ", then ",
      )
    : nowId
      ? `Stay in ${now}`
      : "No place chosen: US federal tax only";
}

/** One option as run: its letter (A is the plan), its words and the moves it ran with. */
export interface RanOption {
  letter: string;
  text: string;
  timeline: LocationSegment[];
}

const LOWER: Record<Bucket, string> = {
  living: "living costs",
  health: "health care",
  housing: "housing",
  taxes: "taxes",
  other: "other costs",
};

const leftAtEnd = (r: TimelineRow) => Number(r.after_tax_ending_balance ?? 0);

/** ", mainly lower taxes": the cost bucket where `best` saves most against `other`. */
function mainly(best: TimelineRow, other: TimelineRow): string {
  const a = budgetBuckets(best.lifetime_budget);
  const b = budgetBuckets(other.lifetime_budget);
  if (!a || !b) return "";
  const k = BUCKETS.reduce((m, x) => (b[x] - a[x] > b[m] - a[m] ? x : m), BUCKETS[0]);
  return b[k] - a[k] > 0 ? `, mainly lower ${LOWER[k]}` : "";
}

/** The answer sentence (results-pages §11): the option that leaves the most after tax without
 * running short, against the plan (or the runner-up when the plan is best), and why. */
export function whereAnswer(rows: TimelineRow[], ran: RanOption[]): string {
  const name = (i: number, mid = false) => {
    const o = ran[i];
    if (!o) return rows[i]!.label;
    if (i === 0) return mid ? "your plan today" : "Your plan today";
    return `${mid ? "option" : "Option"} ${o.letter} (${o.text})`;
  };
  const blocked = rows.filter((r) => !r.ran).length;
  const tail = blocked
    ? ` ${blocked === 1 ? "1 option can't" : `${blocked} options can't`} run yet: fill in ${blocked === 1 ? "its" : "their"} values below.`
    : "";
  const ok = rows
    .map((r, i) => ({ r, i }))
    .filter((x) => x.r.ran && !x.r.shortfall_years)
    .sort((x, y) => leftAtEnd(y.r) - leftAtEnd(x.r));
  if (!ok.length) return `No option runs without running short of money.${tail}`;
  const best = ok[0]!;
  if (ok.length === 1)
    return `${name(best.i)} leaves ${money(leftAtEnd(best.r))} at the end, after tax; no other option runs without running short of money.${tail}`;
  const other = best.i === 0 ? ok[1]! : (ok.find((x) => x.i === 0) ?? ok[1]!);
  const gap = Math.round(leftAtEnd(best.r) - leftAtEnd(other.r));
  if (gap === 0)
    return `${name(best.i)} and ${name(other.i, true)} leave the same at the end, after tax.${tail}`;
  const why = mainly(best.r, other.r);
  return best.i === 0
    ? `Your plan today leaves the most at the end: ${money(gap)} more than ${name(other.i, true)}${why}.${tail}`
    : `${name(best.i)} leaves ${money(gap)} more at the end than ${name(other.i, true)}${why}.${tail}`;
}

/** A blocked option's line: how many values to fill in, in words, and a link per place. */
function BlockedOption({
  row: r,
  places,
  onFillIn,
}: {
  row: TimelineRow;
  places: LocationProfile[];
  onFillIn?: (placeId: string) => void;
}) {
  if (!r.blocked_paths.length) return <p className="warn">Can&apos;t run: {r.blocked}</p>;
  const n = r.blocked_paths.length;
  const perPlace = new Map<string, number>();
  for (const b of r.blocked_paths) {
    const id = /^location:([^.\s]+)\./.exec(b)?.[1];
    if (id) perPlace.set(id, (perPlace.get(id) ?? 0) + 1);
  }
  return (
    <>
      <p className="warn">
        Can&apos;t run yet: fill in {n} value{n === 1 ? "" : "s"} (
        {r.blocked_paths.map((b) => blockedLabel(b, places)).join("; ")}).
      </p>
      {onFillIn &&
        [...perPlace].map(([id, k]) => (
          <button key={id} type="button" className="link" onClick={() => onFillIn(id)}>
            Fill in {k} value{k === 1 ? "" : "s"} for{" "}
            {nameOf(
              places.find((p) => p.id === id),
              id,
            )}{" "}
            ›
          </button>
        ))}
    </>
  );
}

export function TimelineComparePanel({
  scenario,
  onAddTimeline,
  onChange,
  onFillIn,
  nested = false,
}: {
  scenario: Scenario;
  /** Open the Where you live input tab (the empty state's one action). */
  onAddTimeline?: () => void;
  /** "Use option X in my plan" writes the option's moves into the plan (not saved). */
  onChange?: (s: Scenario) => void;
  /** Open the place's "To fill in" on the Where you live tab. */
  onFillIn?: (placeId: string) => void;
  /** Shown as a mode of the Compare tab, under its page answer: this panel's own answer is then
   * a plain lead sentence, so the page keeps one answer. */
  nested?: boolean;
}) {
  const answer = (children: ReactNode, live = false) =>
    nested ? (
      <p className="mode-answer" role={live ? "status" : undefined}>
        {children}
      </p>
    ) : (
      <PageAnswer live={live}>{children}</PageAnswer>
    );
  const profiles = scenario.locations ?? [];
  const places = planPlaces(scenario);
  const [options, setOptions] = useState<PlaceOption[]>(() => defaultOptions(scenario));
  const setOption = (key: number, o: Partial<PlaceOption>) =>
    setOptions(options.map((x) => (x.key === key ? { ...x, ...o } : x)));
  const letter = (i: number) => String.fromCharCode(66 + i); // B, C, … (A is the plan)
  const run = useMutation({
    mutationFn: async (ran: RanOption[]) => ({
      ran,
      result: await compareTimelines(
        scenario,
        ran.map((o): TimelineCandidate => ({
          label: `${o.letter}: ${o.text}`,
          timeline: o.timeline,
        })),
      ),
    }),
  });
  const [used, setUsed] = useState<{ prior: LocationSegment[] | undefined; text: string } | null>(
    null,
  );
  useEffect(() => {
    if (used === null) return;
    const t = setTimeout(() => setUsed(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [used]);
  const ready = options.filter((o) => !optionProblem(scenario, o));
  const compare = () =>
    run.mutate([
      // Option A is the plan's own moves exactly as saved, so it runs as the plan does.
      { letter: "A", text: planText(scenario), timeline: scenario.location_timeline ?? [] },
      ...options.flatMap((o, i) =>
        optionProblem(scenario, o)
          ? []
          : [
              {
                letter: letter(i),
                text: `Move to ${nameOf(
                  places.find((p) => p.id === o.placeId),
                  o.placeId,
                )} in ${o.year}`,
                timeline: optionTimeline(scenario, o.placeId, o.year!),
              },
            ],
      ),
    ]);
  const use = (o: RanOption) => {
    setUsed({
      prior: scenario.location_timeline,
      text: `Your moves now follow option ${o.letter}: ${o.text}. Save to keep them.`,
    });
    onChange?.({ ...scenario, location_timeline: o.timeline });
    run.reset(); // the plan is now that option: its old results no longer say "your plan today"
  };
  const undo = () => {
    if (!used) return;
    const next = { ...scenario, location_timeline: used.prior };
    if (used.prior === undefined) delete next.location_timeline; // as saved: no key at all
    onChange?.(next);
    setUsed(null);
  };
  const undoToast = used && (
    <p className="muted undo-toast" role="status">
      {used.text}{" "}
      <button type="button" className="link" onClick={undo}>
        Undo
      </button>
    </p>
  );
  // Only the plan's own place: nothing to move to yet.
  const now = nowPlaceId(scenario);
  if (!places.some((p) => p.id !== now) && !options.length)
    return (
      <section aria-label="Compare where to live">
        {answer(
          "You have no other places in this plan yet. Add one to compare what living there costs after tax and health care.",
        )}
        <div className="row-actions">
          {onAddTimeline && (
            <button type="button" onClick={onAddTimeline}>
              Add a place
            </button>
          )}
          <a className="button secondary" href={libraryHref()}>
            Find one in the library
          </a>
        </div>
        {undoToast}
      </section>
    );
  const data = run.data?.result;
  const ran = run.data?.ran ?? [];
  const hasBuckets = data?.rows.some((r) => budgetBuckets(r.lifetime_budget)) ?? false;
  const detailCols = [
    "US tax",
    "Local tax",
    "Foreign tax credit",
    "Health care abroad",
    ...(hasBuckets ? ["Property tax", "Wealth tax"] : ["Property and wealth taxes"]),
    "Spending",
    "ACA credit",
    "Medicare surcharge",
    "Left at the end, after tax",
  ];
  const end = planEnd(scenario);
  const allowed = `Allowed: ${scenario.start_year + 1}${end === undefined ? " onward" : ` – ${end}`}.`;
  return (
    <section aria-label="Compare where to live">
      {answer(
        data
          ? whereAnswer(data.rows, ran)
          : ready.length
            ? `Not run yet: compares your plan today with ${ready.length} other option${ready.length === 1 ? "" : "s"} of where to live, on tax, health costs and what is left at the end.`
            : "Add an option below: a place in this plan and the year you would move there.",
        true,
      )}
      <h3>Compare where to live</h3>
      <ol className="where-options" aria-label="Options">
        <li className="where-option">
          <span className="where-letter">A</span>
          <span>
            {planText(scenario)} <span className="muted small">(your plan today)</span>
          </span>
        </li>
        {options.map((o, i) => {
          const L = letter(i);
          const problem = optionProblem(scenario, o);
          return (
            <li key={o.key} className="where-option">
              <span className="where-letter">{L}</span>
              <Field label="Move to" help="location.add_profile">
                <PlacePicker
                  ariaLabel={`Option ${L}: move to`}
                  value={o.placeId}
                  places={places}
                  library={[]}
                  onPick={(id) => setOption(o.key, { placeId: id })}
                />
              </Field>
              <YearField
                label="In"
                ariaLabel={`Option ${L}: move year`}
                value={o.year}
                help="timeline.start_year"
                hint={allowed}
                onCommit={(year) => {
                  const p = optionYearProblem(scenario, year);
                  setOption(o.key, { year });
                  return p;
                }}
              />
              <button
                type="button"
                className="link where-remove"
                aria-label={`Remove option ${L}`}
                onClick={() => setOptions(options.filter((x) => x.key !== o.key))}
              >
                ×
              </button>
              {problem && o.placeId && !optionYearProblem(scenario, o.year) && (
                <p className="field-error where-problem">{problem}</p>
              )}
            </li>
          );
        })}
      </ol>
      <div className="row-actions">
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setOptions([
              ...options,
              {
                key: Math.max(0, ...options.map((o) => o.key)) + 1,
                placeId: "",
                year: suggestedMoveYear(scenario),
              },
            ])
          }
        >
          + Add an option
        </button>
        <span className="muted small">
          From places in this plan · <a href={libraryHref()}>library…</a>
        </span>
      </div>
      <p className="muted small">Runs each option on a copy; your plan is not changed.</p>
      <button type="button" onClick={compare} disabled={run.isPending || !ready.length}>
        {run.isPending ? "Comparing…" : "Compare"}
      </button>
      {undoToast}
      {run.error && (
        <p role="alert" className="error">
          {run.error.message}
        </p>
      )}
      {data && (
        <>
          <ul className="where-results" aria-label="Options compared">
            {data.rows.map((r, i) => {
              const o = ran[i];
              return (
                <li key={r.label} className="where-result">
                  <p className="where-result-title">{o ? `${o.letter}: ${o.text}` : r.label}</p>
                  {r.ran ? (
                    <p>
                      {money(leftAtEnd(r))} left at the end, after tax
                      {r.shortfall_years
                        ? ` · runs short of money in ${r.shortfall_years} year${r.shortfall_years === 1 ? "" : "s"}`
                        : ""}
                    </p>
                  ) : (
                    <BlockedOption row={r} places={places} onFillIn={onFillIn} />
                  )}
                  {r.ran && o && i > 0 && onChange && (
                    <button type="button" className="secondary" onClick={() => use(o)}>
                      Use option {o.letter} in my plan
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <TimelineCostTable rows={data.rows} />
          <details className="fold" open={!hasBuckets}>
            <summary>Tax and health details by place</summary>
            <div className="table-wrap">
              <table className="mini stack-table" aria-label="Details by place" {...stackTable}>
                <thead {...rowgroup}>
                  <tr {...row}>
                    <th {...colHead}>Where you live</th>
                    {detailCols.map((h) => (
                      <th key={h} {...colHead}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody {...rowgroup}>
                  {data.rows.map((r) => {
                    const b = r.lifetime_budget;
                    // One cell per header column, for a blocked row's span too.
                    const assets = hasBuckets
                      ? [b?.property_tax ?? null, b?.wealth_tax ?? null]
                      : [r.lifetime_asset_tax];
                    const cells = [
                      r.lifetime_us_tax,
                      r.lifetime_local_tax,
                      r.lifetime_foreign_tax_credit,
                      r.lifetime_local_health_cost,
                      ...assets,
                      r.lifetime_spending,
                      r.lifetime_aca_credit,
                      r.lifetime_irmaa_surcharge,
                      r.after_tax_ending_balance,
                    ];
                    return (
                      <tr key={r.label} {...row}>
                        <th {...rowHead} title={labelOf(r.timeline, profiles)}>
                          {r.label}
                        </th>
                        {r.ran ? (
                          cells.map((v, i) => (
                            <td key={i} {...cell(detailCols[i]!)}>
                              {v == null ? "—" : money(Number(v))}
                            </td>
                          ))
                        ) : (
                          <td colSpan={cells.length} className="warn" role="cell">
                            Blocked: needs{" "}
                            {r.blocked_paths.map((b) => blockedLabel(b, profiles)).join("; ") ||
                              r.blocked}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
