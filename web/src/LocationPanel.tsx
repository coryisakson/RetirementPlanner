import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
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
import Advanced from "./Advanced";
import { BUCKET_LABEL, BUCKETS, budgetBuckets, type Bucket } from "./costBuckets";
import CostNotices from "./CostNotices";
import {
  housingNotices,
  locationNotice,
  OVERLAP_TEXT,
  overlappingYears,
  planEnd,
} from "./costWarnings";
import Explainer from "./Explainer";
import { FeieSegmentFields } from "./FeiePanel";
import { Check, Field } from "./FormFields";
import { money } from "./format";
import HelpTip from "./HelpTip";
import NumberInput from "./NumberInput";
import PageAnswer from "./PageAnswer";
import PhoneCards from "./PhoneCards";
import { blockedLabel, placeTitle } from "./placeLabels";
import { ProfileFacts } from "./ProfileFacts";
import RepeatingList from "./RepeatingList";
import { cell, colHead, row, rowgroup, rowHead, stackTable } from "./stackTable";
import { Collapsible } from "./Tabs";

const POLICIES: [MortgagePolicy, string][] = [
  ["keep", "Keep (contract payments)"],
  ["accelerate", "Accelerate: extra principal each month"],
  ["payoff", "Pay off in one sum in a chosen year"],
];

const NEW_MORTGAGE: MortgagePlan = {
  balance: "300000.00",
  annual_rate: "0.065",
  monthly_payment: "2275.00",
  remaining_months: 240,
  escrow_annual: "0.00",
  escrow_property_tax: "0.00",
  policy: "keep",
};

export function nameOf(p: LocationProfile | undefined, id: string): string {
  return p ? p.name || p.id : id;
}

/** The years a place is lived in: "2035-2045", "2046 onward" (the last move has no end). */
function yearsAt(scenario: Scenario, id: string): string[] {
  const t = scenario.location_timeline ?? [];
  return t
    .map((s, i) => ({ s, last: i + 1 >= t.length, end: t[i + 1]?.start_year - 1 }))
    .filter(({ s }) => s.location_id === id)
    .map(({ s, last, end }) => (last ? `${s.start_year} onward` : `${s.start_year}-${end}`));
}

/** One-line summary of a place for its collapsed header: "Stuttgart 2035-2045, FEIE on". FEIE
 * is named only when someone claims it (most people abroad are retired, with no wages). */
export function profileSummary(scenario: Scenario, p: LocationProfile): string {
  const years = yearsAt(scenario, p.id);
  const feie = (scenario.location_timeline ?? []).some(
    (s) => s.location_id === p.id && Object.values(s.feie ?? {}).some((c) => c?.claim_feie),
  );
  const where = years.length ? years.join(", ") : "no move here yet";
  return `${nameOf(p, p.id)} ${where}${feie ? ", FEIE on" : ""}`;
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

/** The places a home, a property or the domicile can be at: the plan's copies, plus the plan's
 * own location when it is not one of them (the engine accepts it there too). */
export function planPlaces(scenario: Scenario): LocationProfile[] {
  const list = scenario.locations ?? [];
  const own = scenario.location;
  return own && !list.some((p) => p.id === own.id) ? [...list, own] : list;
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

function homeSummary(scenario: Scenario): string {
  const h = scenario.home;
  if (!h) return "No home entered";
  const p = planPlaces(scenario).find((x) => x.id === h.location_id);
  return `${money(Number(h.value))} at ${nameOf(p, h.location_id)}`;
}

/** Where you live: the moves, the plan's copies of its places, FX and the regime checklist. Each
 * place collapses to a summary line. */
export function LocationsSection({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const library = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const profiles = scenario.locations ?? [];
  const timeline = scenario.location_timeline ?? [];
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
  const [pick, setPick] = useState("");
  const overlaps = overlappingYears(timeline);
  const setTimeline = (t: LocationSegment[]) => onChange({ ...scenario, location_timeline: t });
  const setProfile = (p: LocationProfile) =>
    onChange({ ...scenario, locations: profiles.map((x) => (x.id === p.id ? p : x)) });
  const currencies = Array.from(
    new Set(profiles.map((p) => p.currency ?? "USD").filter((c) => c !== "USD")),
  );
  const fx = scenario.assumptions.fx ?? {};
  const end = planEnd(scenario);
  const yearRange = `${scenario.start_year + 1}${end === undefined ? "" : ` to ${end}`}`;
  /** Why a new entry cannot start in `year`, or null. The start year is where you live now, so a
   * new entry starts after it; one year holds one entry (two would overlap). */
  const newYearProblem = (year: number): string | null =>
    !Number.isInteger(year) || year <= scenario.start_year || (end !== undefined && year > end)
      ? `Enter a year from ${yearRange}.`
      : timeline.some((x) => x.start_year === year)
        ? `A move already starts in ${year}.`
        : null;

  return (
    <Collapsible id="locations" title="Where you live" summary={locationsSummary(scenario)}>
      <Explainer id="locations" />
      <CostNotices notices={[locationNotice(scenario)].filter((n) => n !== null)} />
      <Field label="A state that still taxes you after you leave" help="domicile_state">
        <select
          value={scenario.domicile_state_id ?? ""}
          onChange={(e) => onChange({ ...scenario, domicile_state_id: e.target.value || null })}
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
      <p className="muted help">The state that keeps taxing you as a resident, even abroad.</p>
      <p className="help">
        Where you live each year: your tax home. Each move runs from its year until the next move;
        the last one runs onward, with no end. With no move, the plan&apos;s place counts from the
        start year onward, with its state income tax and home property tax.
      </p>
      <h3>Places in this plan</h3>
      <ul className="profiles">
        {profiles.map((p) => (
          <li key={p.id}>
            <Collapsible
              id={`location.${p.id}`}
              title={placeTitle(p)}
              summary={profileSummary(scenario, p)}
            >
              {p.special_regime && (
                <details className="regime-checklist">
                  <summary>{p.special_regime.name}: eligibility checklist</summary>
                  {p.special_regime.checklist.map((c, i) => (
                    <label key={c.key} className="check">
                      <input
                        type="checkbox"
                        checked={c.ticked}
                        onChange={(e) =>
                          setProfile({
                            ...p,
                            special_regime: {
                              ...p.special_regime!,
                              checklist: p.special_regime!.checklist.map((x, j) =>
                                j === i ? { ...x, ticked: e.target.checked } : x,
                              ),
                            },
                          })
                        }
                      />
                      {c.label}
                    </label>
                  ))}
                  <p className="muted">
                    The regime applies only when every item is ticked; then for{" "}
                    {p.special_regime.duration_years.value ?? "?"} years from the move, after which
                    the normal settings apply.
                  </p>
                </details>
              )}
              <ProfileFacts profile={p} onChange={setProfile} />
              <Advanced id="profile" title="Advanced: living costs">
                <Field label="Living-cost multiplier" help="location.living_cost_multiplier" inline>
                  <NumberInput
                    step={0.05}
                    min={0.1}
                    value={p.living_cost?.multiplier ?? "1"}
                    onValue={(_, text) =>
                      setProfile({
                        ...p,
                        living_cost: {
                          extra_annual: "0",
                          ...p.living_cost,
                          multiplier: text,
                        },
                      })
                    }
                  />
                </Field>
              </Advanced>
            </Collapsible>
          </li>
        ))}
      </ul>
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

      <h3>Moves</h3>
      <RepeatingList<LocationSegment, { location_id: string; start_year: number | null }>
        label="Moves"
        noun="move"
        addLabel="Add a move"
        addDisabled={profiles.length === 0}
        items={timeline}
        onChange={setTimeline}
        sort={(t) => [...t].sort((x, y) => x.start_year - y.start_year)}
        itemName={(seg, i) => `Move ${i + 1}, from ${seg.start_year}`}
        columns={[
          { header: "From year", cell: (seg) => seg.start_year },
          {
            header: "Until year",
            cell: (_seg, i, all) => (i + 1 < all.length ? all[i + 1].start_year - 1 : "onward"),
          },
          {
            header: "Lives at",
            cell: (seg) =>
              byId[seg.location_id]
                ? nameOf(byId[seg.location_id], seg.location_id)
                : seg.location_id,
          },
        ]}
        warn={(seg) =>
          overlaps.includes(seg.start_year)
            ? OVERLAP_TEXT(seg.start_year)
            : byId[seg.location_id]
              ? null
              : "Its place is not in this plan"
        }
        empty={
          scenario.location
            ? `No move saved: ${nameOf(scenario.location, scenario.location.id)} counts as where you live from ${scenario.start_year} onward. Add a move to say where you live from a given year.`
            : "No place to live chosen: US federal tax only. Add a move to say where you live from a given year."
        }
        draft={{
          title: "New move",
          addText: "Add this move",
          // Empty until the user picks: a new entry never moves the household on its own.
          make: () => ({ location_id: "", start_year: null }),
          toItem: (d) =>
            byId[d.location_id] && d.start_year !== null && !newYearProblem(d.start_year)
              ? { location_id: d.location_id, start_year: d.start_year }
              : null,
          render: (d, set) => (
            <div>
              <div className="row">
                <Field label="Live at" help="timeline.location">
                  <select
                    aria-label="New move place"
                    value={d.location_id}
                    onChange={(e) => set({ ...d, location_id: e.target.value })}
                  >
                    <option value="">Choose a place…</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {nameOf(p, p.id)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="From year" help="timeline.start_year">
                  {/* No min/max on the box: a number under its min never reaches the draft, which
                      would keep the last valid year while showing another. The draft checks. */}
                  <NumberInput
                    nullable
                    aria-label="New move start year"
                    inputMode="numeric"
                    value={d.start_year}
                    onValue={(n) => set({ ...d, start_year: n })}
                  />
                </Field>
              </div>
              <p className="muted help" role="status">
                {(d.start_year !== null && newYearProblem(d.start_year)) ||
                  `Pick a place and a year from ${yearRange}. Nothing changes until you add it.`}
              </p>
            </div>
          ),
        }}
        duplicate={(seg) => ({ ...structuredClone(seg), start_year: seg.start_year + 5 })}
        renderEditor={(seg, update, i, remove) => (
          <div>
            <div className="row">
              <Field label="From year" help="timeline.start_year">
                <NumberInput
                  aria-label={`Move ${i + 1} start year`}
                  min={scenario.start_year}
                  max={planEnd(scenario)}
                  inputMode="numeric"
                  value={seg.start_year}
                  onValue={(n) => update({ ...seg, start_year: n })}
                />
              </Field>
              <Field label="Live at" help="timeline.location">
                <select
                  aria-label={`Move ${i + 1} place`}
                  value={seg.location_id}
                  onChange={(e) => update({ ...seg, location_id: e.target.value })}
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {nameOf(p, p.id)}
                    </option>
                  ))}
                </select>
              </Field>
              <button type="button" className="secondary" onClick={remove}>
                Remove
              </button>
            </div>
            {byId[seg.location_id]?.country === "DE" && (
              <Check
                label="SOFA exemption (no local health premiums or German income tax for these years)"
                help="timeline.sofa"
                ariaLabel={`Move ${i + 1} SOFA exemption`}
                checked={seg.sofa_exemption ?? false}
                onChange={(on) => update({ ...seg, sofa_exemption: on })}
              />
            )}
            <FeieSegmentFields
              scenario={scenario}
              index={i}
              profile={byId[seg.location_id]}
              onChange={update}
            />
          </div>
        )}
      />
      {overlaps.map((y) => (
        <p key={y} className="warn" role="alert">
          ⚠ {OVERLAP_TEXT(y)} The plan cannot run until then.
        </p>
      ))}
      {currencies.length > 0 && (
        <Advanced id="fx" title="Advanced: exchange rates">
          {currencies.map((c) => (
            <Field
              key={c}
              label={`US dollars per ${c} (fixed FX assumption)`}
              help="assumptions.fx"
            >
              <NumberInput
                step={0.0001}
                value={fx[c]}
                onValue={(_, text) =>
                  onChange({
                    ...scenario,
                    assumptions: { ...scenario.assumptions, fx: { ...fx, [c]: text } },
                  })
                }
              />
            </Field>
          ))}
        </Advanced>
      )}
    </Collapsible>
  );
}

/** Mortgage (payments, escrow, payoff policy) and the home for property taxes; each block
 * collapses to a summary line. */
export function MortgageSection({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const places = planPlaces(scenario);
  const m = scenario.mortgage ?? null;
  const setM = (next: Partial<MortgagePlan>) =>
    onChange({ ...scenario, mortgage: { ...(m ?? NEW_MORTGAGE), ...next } });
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
          <button type="button" className="secondary" onClick={() => setM({})}>
            Add a mortgage
          </button>
        ) : (
          <>
            <div className="row">
              {(
                [
                  ["balance", "Balance owed", "mortgage.balance"],
                  ["annual_rate", "Annual rate (0.065 = 6.5%)", "mortgage.annual_rate"],
                  ["monthly_payment", "Monthly payment (P&I)", "mortgage.monthly_payment"],
                  ["escrow_annual", "Escrow a year (tax + insurance)", "mortgage.escrow_annual"],
                  ["escrow_property_tax", "of which property tax", "mortgage.escrow_property_tax"],
                ] as [keyof MortgagePlan, string, string][]
              ).map(([k, label, help]) => (
                <Field key={k} label={label} help={help}>
                  <NumberInput
                    value={String(m[k] ?? "")}
                    onValue={(_, text) => setM({ [k]: text })}
                  />
                </Field>
              ))}
              <Field label="Months left" help="mortgage.remaining_months">
                <NumberInput
                  value={m.remaining_months}
                  onValue={(n) => setM({ remaining_months: n })}
                />
              </Field>
            </div>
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
                  <NumberInput
                    value={m.extra_monthly}
                    onValue={(_, text) => setM({ extra_monthly: text })}
                  />
                </Field>
              )}
              {m.policy === "payoff" && (
                <>
                  <Field label="Payoff year" help="mortgage.payoff_year">
                    <NumberInput value={m.payoff_year} onValue={(n) => setM({ payoff_year: n })} />
                  </Field>
                  <Field label="Paid from account" help="mortgage.payoff_account">
                    <select
                      value={m.payoff_account_id ?? ""}
                      onChange={(e) => setM({ payoff_account_id: e.target.value })}
                    >
                      <option value="">Choose…</option>
                      {scenario.accounts.map((a) => (
                        <option key={a.account.id} value={a.account.id}>
                          {a.account.name || a.account.id}
                        </option>
                      ))}
                    </select>
                  </Field>
                </>
              )}
              <button
                type="button"
                className="secondary"
                onClick={() => onChange({ ...scenario, mortgage: null })}
              >
                Remove mortgage
              </button>
            </div>
          </>
        )}
      </Collapsible>
      <Collapsible id="home" title="Home (property taxes)" summary={homeSummary(scenario)}>
        {scenario.home ? (
          <>
            <div className="row">
              <Field label="Home value (today's $)" help="home.value">
                <NumberInput
                  value={scenario.home.value}
                  onValue={(_, text) =>
                    onChange({ ...scenario, home: { ...scenario.home!, value: text } })
                  }
                />
              </Field>
              <AssessedField
                label="Assessed / market value (%)"
                help="home.assessed_ratio"
                ariaLabel="Home assessed ratio"
                ratio={scenario.home.assessed_ratio}
                onRatio={(r) =>
                  onChange({ ...scenario, home: { ...scenario.home!, assessed_ratio: r } })
                }
              />
              <Field label="Located at" help="home.location">
                <select
                  value={scenario.home.location_id}
                  onChange={(e) =>
                    onChange({
                      ...scenario,
                      home: { ...scenario.home!, location_id: e.target.value },
                    })
                  }
                >
                  {!places.some((p) => p.id === scenario.home!.location_id) && (
                    <option value={scenario.home.location_id}>Choose a place…</option>
                  )}
                  {places.map((p) => (
                    <option key={p.id} value={p.id}>
                      {nameOf(p, p.id)}
                    </option>
                  ))}
                </select>
              </Field>
              <button
                type="button"
                className="secondary"
                onClick={() => onChange({ ...scenario, home: null })}
              >
                Remove home
              </button>
            </div>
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
            onClick={() =>
              onChange({
                ...scenario,
                home: { value: "500000.00", location_id: newItemPlace(scenario, places) },
              })
            }
          >
            Add a home
          </button>
        )}
      </Collapsible>
      <PropertiesBlock scenario={scenario} onChange={onChange} />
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
      summary={
        x.sold_year
          ? `Sold in ${x.sold_year}, ${Number(x.selling_cost_pct ?? "0.06") * 100}% costs`
          : "Not sold"
      }
    >
      <div className="row">
        <Field label="Cost basis (today's $, blank: value)" help="sale.basis">
          <NumberInput
            nullable
            aria-label={`${name} cost basis`}
            value={x.purchase_basis}
            onValue={(n, text) => onSet({ purchase_basis: n === null ? null : text })}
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
        <Field label="Reinvest proceeds in" help="sale.proceeds">
          <select
            aria-label={`${name} proceeds account`}
            value={x.sale_proceeds_to ?? ""}
            onChange={(e) =>
              onSet({ sale_proceeds_to: e.target.value === "" ? null : e.target.value })
            }
          >
            <option value="">Do not reinvest (spend the proceeds)</option>
            {sinks.map((a) => (
              <option key={a.account.id} value={a.account.id}>
                {a.account.name || a.account.id}
              </option>
            ))}
          </select>
        </Field>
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
              aria-label={`${name} sold year`}
              value={x.sold_year}
              onValue={(n) => onSet({ sold_year: n })}
            />
          </Field>
        )}
        {home && (
          <Field label="Primary residence" help="sale.primary">
            <input
              type="checkbox"
              aria-label={`${name} primary residence`}
              checked={(x as HomePlan).primary_residence ?? true}
              onChange={(e) => onSet({ primary_residence: e.target.checked })}
            />
          </Field>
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
          <NumberInput
            aria-label={`${name} monthly rent`}
            value={x.monthly_rent ?? "0"}
            onValue={(_, text) => onSet({ monthly_rent: text })}
          />
        </Field>
        <Field label="Rent growth (blank: inflation)" help="rental.growth">
          <NumberInput
            nullable
            step={0.001}
            aria-label={`${name} rent growth`}
            value={x.rent_growth}
            onValue={(n, text) => onSet({ rent_growth: n === null ? null : text })}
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
          <NumberInput
            aria-label={`${name} rental expenses`}
            value={x.rental_expenses_annual ?? "0"}
            onValue={(_, text) => onSet({ rental_expenses_annual: text })}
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
          <NumberInput
            nullable
            aria-label={`${name} depreciable basis`}
            value={x.depreciable_basis}
            onValue={(n, text) => onSet({ depreciable_basis: n === null ? null : text })}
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
            value: "400000.00",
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
        renderEditor={(x, update, i, remove) => {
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
                  <NumberInput
                    aria-label={`Property ${n} value`}
                    value={x.value}
                    onValue={(_, text) => set({ value: text })}
                  />
                </Field>
                <Field label="Growth (blank: inflation)" help="properties.growth">
                  <NumberInput
                    nullable
                    step={0.001}
                    aria-label={`Property ${n} growth`}
                    value={x.growth}
                    onValue={(g, text) => set({ growth: g === null ? null : text })}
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
                <button
                  type="button"
                  className="secondary"
                  aria-label={`Remove property ${n}`}
                  onClick={remove}
                >
                  Remove
                </button>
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

export function TimelineComparePanel({
  scenario,
  onAddTimeline,
  nested = false,
}: {
  scenario: Scenario;
  /** Open the Locations input tab (the empty state's one action). */
  onAddTimeline?: () => void;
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
  const candidates: TimelineCandidate[] = [];
  if (scenario.location_timeline?.length)
    candidates.push({ label: "Your plan's moves", timeline: scenario.location_timeline });
  for (const p of profiles)
    candidates.push({
      label: `${nameOf(p, p.id)} throughout`,
      timeline: [{ location_id: p.id, start_year: scenario.start_year }],
    });
  const us = profiles.find((p) => p.us_resident);
  const moveYear = suggestedMoveYear(scenario);
  if (us && moveYear > scenario.start_year)
    for (const p of profiles.filter((x) => !x.us_resident))
      candidates.push({
        label: `${nameOf(us, us.id)} to ${moveYear - 1}, then ${nameOf(p, p.id)}`,
        timeline: [
          { location_id: us.id, start_year: scenario.start_year },
          { location_id: p.id, start_year: moveYear },
        ],
      });
  const run = useMutation({ mutationFn: () => compareTimelines(scenario, candidates) });
  // One timeline (the plan's own place) leaves nothing to compare.
  if (candidates.length < 2)
    return (
      <section aria-label="Compare locations">
        {answer(
          "You have no places to compare yet. Add places on Inputs › Where you live to compare what living in each one costs after tax and health care.",
        )}
        {onAddTimeline && (
          <button type="button" onClick={onAddTimeline}>
            Add a place
          </button>
        )}
      </section>
    );
  const hasBuckets = run.data?.rows.some((r) => budgetBuckets(r.lifetime_budget)) ?? false;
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
  return (
    <section aria-label="Compare locations">
      {answer(
        run.data
          ? run.data.reason
          : `Not run yet: runs the same plan with ${candidates.length} choices of where to live and compares tax, health costs and what is left at the end.`,
        true,
      )}
      <p className="help">
        The same plan for each choice of where to live. A choice that needs an unverified value is
        listed with the values to fill in for that place.
      </p>
      <button type="button" onClick={() => run.mutate()} disabled={run.isPending}>
        {run.isPending ? "Comparing…" : "Compare where to live"}
      </button>
      {run.error && (
        <p role="alert" className="error">
          {run.error.message}
        </p>
      )}
      {run.data && (
        <>
          <TimelineCostTable rows={run.data.rows} />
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
                  {run.data.rows.map((r) => {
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
