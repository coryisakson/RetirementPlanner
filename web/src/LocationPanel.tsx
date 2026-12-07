import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  compareTimelines,
  listLocations,
  type LocationProfile,
  type LocationSegment,
  type MortgagePlan,
  type MortgagePolicy,
  type PropertyPlan,
  type Scenario,
  type TimelineCandidate,
} from "./api";
import { FeieSegmentFields } from "./FeiePanel";
import { money } from "./format";
import { ProfileFacts } from "./ProfileFacts";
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

function nameOf(p: LocationProfile | undefined, id: string): string {
  return p ? p.name || p.id : id;
}

/** The years a profile is in force on the timeline: "2035-2045", "2046-end". */
function yearsAt(scenario: Scenario, id: string): string[] {
  const t = scenario.location_timeline ?? [];
  return t
    .map((s, i) => ({ s, end: i + 1 < t.length ? t[i + 1].start_year - 1 : scenario.end_year }))
    .filter(({ s }) => s.location_id === id)
    .map(({ s, end }) => (end == null ? `${s.start_year}-end` : `${s.start_year}-${end}`));
}

/** One-line summary of a profile for its collapsed header: "Stuttgart 2035-2045, FEIE on". */
export function profileSummary(scenario: Scenario, p: LocationProfile): string {
  const years = yearsAt(scenario, p.id);
  const feie = (scenario.location_timeline ?? []).some(
    (s) => s.location_id === p.id && Object.values(s.feie ?? {}).some((c) => c?.claim_feie),
  );
  const where = years.length ? years.join(", ") : "not on the timeline";
  return `${nameOf(p, p.id)} ${where}${p.us_resident ? "" : `, FEIE ${feie ? "on" : "off"}`}`;
}

export function locationsSummary(scenario: Scenario): string {
  const profiles = scenario.locations ?? [];
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
  const t = scenario.location_timeline ?? [];
  const n = `${profiles.length} profile${profiles.length === 1 ? "" : "s"}`;
  if (!profiles.length) return "No location profiles (US location every year)";
  if (!t.length) return `${n}; no timeline (US location every year)`;
  return `${n}; ${t.map((s) => `${nameOf(byId[s.location_id], s.location_id)} from ${s.start_year}`).join(", then ")}`;
}

export function mortgageSummary(m: MortgagePlan | null | undefined): string {
  if (!m) return "No mortgage";
  const policy =
    POLICIES.find(([k]) => k === m.policy)?.[1]
      .split(/[:(]/)[0]
      .trim() ?? m.policy;
  return `${money(Number(m.balance))} at ${(Number(m.annual_rate) * 100).toFixed(2)}%, ${m.remaining_months} months left, ${policy}${m.policy === "payoff" && m.payoff_year ? ` in ${m.payoff_year}` : ""}`;
}

function homeSummary(scenario: Scenario): string {
  const h = scenario.home;
  if (!h) return "No home entered";
  const p = (scenario.locations ?? []).find((x) => x.id === h.location_id);
  return `${money(Number(h.value))} at ${nameOf(p, h.location_id)}`;
}

/** Timeline editor, plan copies of location profiles, FX and the regime checklist. Each profile
 * collapses to a summary line. */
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
  const setTimeline = (t: LocationSegment[]) =>
    onChange({
      ...scenario,
      location_timeline: [...t].sort((a, b) => a.start_year - b.start_year),
    });
  const setProfile = (p: LocationProfile) =>
    onChange({ ...scenario, locations: profiles.map((x) => (x.id === p.id ? p : x)) });
  const currencies = Array.from(
    new Set(profiles.map((p) => p.currency ?? "USD").filter((c) => c !== "USD")),
  );
  const fx = scenario.assumptions.fx ?? {};

  return (
    <Collapsible id="locations" title="Locations and timeline" summary={locationsSummary(scenario)}>
      <p className="help">
        Where you live each year. US federal tax is always computed; the profile in force adds local
        tax, special regimes, health and living costs. With no timeline every year uses the
        plan&apos;s US location as before. Profiles are copied into the plan and saved with it.
      </p>
      <h4>Profiles in this plan</h4>
      <ul className="profiles">
        {profiles.map((p) => (
          <li key={p.id}>
            <Collapsible
              id={`location.${p.id}`}
              title={`${nameOf(p, p.id)} (${p.country}, ${p.currency ?? "USD"})`}
              summary={profileSummary(scenario, p)}
            >
              {p.special_regime && (
                <details>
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
              <label className="field inline">
                <span>Living-cost multiplier</span>
                <input
                  type="number"
                  step={0.05}
                  min={0.1}
                  value={p.living_cost?.multiplier ?? "1"}
                  onChange={(e) =>
                    setProfile({
                      ...p,
                      living_cost: {
                        extra_annual: "0",
                        ...p.living_cost,
                        multiplier: e.target.value,
                      },
                    })
                  }
                />
              </label>
            </Collapsible>
          </li>
        ))}
      </ul>
      <label className="field">
        <span>State of domicile</span>
        <select
          value={scenario.domicile_state_id ?? ""}
          onChange={(e) => onChange({ ...scenario, domicile_state_id: e.target.value || null })}
        >
          <option value="">None</option>
          {profiles
            .filter((p) => p.us_resident)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {nameOf(p, p.id)}
              </option>
            ))}
        </select>
      </label>
      <p className="help">
        Idaho taxes its residents on all income, even while you live abroad. Choose it if you have
        kept Idaho domicile; leave blank if you have established non-residency. No credit is given
        for German tax. Social Security is exempt in Idaho.
      </p>
      <div className="row">
        <label className="field">
          <span>Add a profile from the library</span>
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
        </label>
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

      <h4>Timeline</h4>
      {timeline.length === 0 && <p className="muted">No timeline: US location every year.</p>}
      {timeline.map((seg, i) => (
        <div key={i}>
          <div className="row">
            <label className="field">
              <span>From year</span>
              <input
                type="number"
                aria-label={`Segment ${i + 1} start year`}
                value={seg.start_year}
                onChange={(e) =>
                  setTimeline(
                    timeline.map((s, j) =>
                      j === i ? { ...s, start_year: Number(e.target.value) } : s,
                    ),
                  )
                }
              />
            </label>
            <label className="field">
              <span>Live at</span>
              <select
                aria-label={`Segment ${i + 1} location`}
                value={seg.location_id}
                onChange={(e) =>
                  setTimeline(
                    timeline.map((s, j) => (j === i ? { ...s, location_id: e.target.value } : s)),
                  )
                }
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {nameOf(p, p.id)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="secondary"
              onClick={() => setTimeline(timeline.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </div>
          {byId[seg.location_id]?.country === "DE" && (
            <label className="check">
              <input
                type="checkbox"
                aria-label={`Segment ${i + 1} SOFA exemption`}
                checked={seg.sofa_exemption ?? false}
                onChange={(e) =>
                  setTimeline(
                    timeline.map((s, j) =>
                      j === i ? { ...s, sofa_exemption: e.target.checked } : s,
                    ),
                  )
                }
              />
              SOFA exemption (no local health premiums or German income tax for these years)
            </label>
          )}
          <FeieSegmentFields
            scenario={scenario}
            index={i}
            profile={byId[seg.location_id]}
            onChange={(next) => setTimeline(timeline.map((s, j) => (j === i ? next : s)))}
          />
        </div>
      ))}
      <button
        type="button"
        disabled={profiles.length === 0}
        onClick={() =>
          setTimeline([
            ...timeline,
            {
              location_id: profiles[0]?.id ?? "",
              start_year: timeline.length
                ? timeline[timeline.length - 1].start_year + 5
                : scenario.start_year,
            },
          ])
        }
      >
        Add segment
      </button>
      {currencies.map((c) => (
        <label className="field" key={c}>
          <span>US dollars per {c} (fixed FX assumption)</span>
          <input
            type="number"
            step={0.0001}
            value={fx[c] ?? ""}
            onChange={(e) =>
              onChange({
                ...scenario,
                assumptions: { ...scenario.assumptions, fx: { ...fx, [c]: e.target.value } },
              })
            }
          />
        </label>
      ))}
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
  const profiles = scenario.locations ?? [];
  const m = scenario.mortgage ?? null;
  const setM = (next: Partial<MortgagePlan>) =>
    onChange({ ...scenario, mortgage: { ...(m ?? NEW_MORTGAGE), ...next } });
  return (
    <>
      <Collapsible id="mortgage" title="Mortgage" summary={mortgageSummary(m)}>
        {m === null ? (
          <button type="button" onClick={() => setM({})}>
            Add a mortgage
          </button>
        ) : (
          <>
            <div className="row">
              {(
                [
                  ["balance", "Balance owed"],
                  ["annual_rate", "Annual rate (0.065 = 6.5%)"],
                  ["monthly_payment", "Monthly payment (P&I)"],
                  ["escrow_annual", "Escrow a year (tax + insurance)"],
                  ["escrow_property_tax", "of which property tax"],
                ] as [keyof MortgagePlan, string][]
              ).map(([k, label]) => (
                <label className="field" key={k}>
                  <span>{label}</span>
                  <input
                    type="number"
                    value={String(m[k] ?? "")}
                    onChange={(e) => setM({ [k]: e.target.value })}
                  />
                </label>
              ))}
              <label className="field">
                <span>Months left</span>
                <input
                  type="number"
                  value={m.remaining_months}
                  onChange={(e) => setM({ remaining_months: Number(e.target.value) })}
                />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span>Policy</span>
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
              </label>
              {m.policy === "accelerate" && (
                <label className="field">
                  <span>Extra principal a month</span>
                  <input
                    type="number"
                    value={m.extra_monthly ?? ""}
                    onChange={(e) => setM({ extra_monthly: e.target.value })}
                  />
                </label>
              )}
              {m.policy === "payoff" && (
                <>
                  <label className="field">
                    <span>Payoff year</span>
                    <input
                      type="number"
                      value={m.payoff_year ?? ""}
                      onChange={(e) => setM({ payoff_year: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>Paid from account</span>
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
                  </label>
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
            <p className="help">
              Payments, escrow and any payoff are added to spending (keep them out of the spending
              plan). Interest goes on Schedule A when itemizing beats the standard deduction.
            </p>
          </>
        )}
      </Collapsible>
      <Collapsible id="home" title="Home (property taxes)" summary={homeSummary(scenario)}>
        {scenario.home ? (
          <div className="row">
            <label className="field">
              <span>Home value (today&apos;s $)</span>
              <input
                type="number"
                value={scenario.home.value}
                onChange={(e) =>
                  onChange({ ...scenario, home: { ...scenario.home!, value: e.target.value } })
                }
              />
            </label>
            <AssessedField
              label="Assessed / market value (%)"
              ariaLabel="Home assessed ratio"
              ratio={scenario.home.assessed_ratio}
              onRatio={(r) =>
                onChange({ ...scenario, home: { ...scenario.home!, assessed_ratio: r } })
              }
            />
            <label className="field">
              <span>Located at</span>
              <select
                value={scenario.home.location_id}
                onChange={(e) =>
                  onChange({
                    ...scenario,
                    home: { ...scenario.home!, location_id: e.target.value },
                  })
                }
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {nameOf(p, p.id)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="secondary"
              onClick={() => onChange({ ...scenario, home: null })}
            >
              Remove home
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={profiles.length === 0}
            onClick={() =>
              onChange({ ...scenario, home: { value: "500000.00", location_id: profiles[0].id } })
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

/** Other owned properties: each is taxed at its own location's property-tax rate every year it
 * is owned, wherever the household lives (no homeowner exemption). */
const ASSESSED_HELP =
  "Counties tax assessed value. If your assessor values the property below market, enter the " +
  "ratio (e.g. 80). The estate always uses market value.";

const toPct = (ratio: string | undefined) =>
  String(Number((Number(ratio ?? "1") * 100).toFixed(2)));

/** Percent entry for an assessed / market ratio (stored as a decimal, 1 = 100%). Keeps its own
 * text while typing and commits only values in (0, 150]. */
function AssessedField({
  label,
  ariaLabel,
  ratio,
  onRatio,
}: {
  label: string;
  ariaLabel: string;
  ratio: string | undefined;
  onRatio: (r: string) => void;
}) {
  const shown = toPct(ratio);
  const [text, setText] = useState(shown);
  const [seen, setSeen] = useState(shown);
  if (shown !== seen) {
    setSeen(shown);
    setText(shown);
  }
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        step="1"
        min="1"
        max="150"
        aria-label={ariaLabel}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const pct = Number(e.target.value);
          if (e.target.value !== "" && pct > 0 && pct <= 150) {
            const r = String(Number((pct / 100).toFixed(4)));
            setSeen(toPct(r));
            onRatio(r);
          }
        }}
      />
      <small className="help">{ASSESSED_HELP}</small>
    </label>
  );
}

function PropertiesBlock({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const profiles = scenario.locations ?? [];
  const list = scenario.properties ?? [];
  const set = (i: number, next: Partial<PropertyPlan>) =>
    onChange({ ...scenario, properties: list.map((x, j) => (j === i ? { ...x, ...next } : x)) });
  const add = () => {
    let n = list.length + 1;
    while (list.some((x) => x.id === `property-${n}`)) n += 1;
    onChange({
      ...scenario,
      properties: [
        ...list,
        {
          id: `property-${n}`,
          label: `Property ${n}`,
          location_id: profiles[0].id,
          value: "400000.00",
          growth: null,
          sold_year: null,
          rented: false,
          assessed_ratio: "1",
        },
      ],
    });
  };
  return (
    <Collapsible
      id="properties"
      title="Other properties (property taxes)"
      summary={propertiesSummary(scenario)}
    >
      {list.map((x, i) => {
        const n = i + 1;
        return (
          <div className="row" key={x.id}>
            <label className="field">
              <span>Label</span>
              <input
                aria-label={`Property ${n} label`}
                value={x.label}
                onChange={(e) => set(i, { label: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Located at</span>
              <select
                aria-label={`Property ${n} located at`}
                value={x.location_id}
                onChange={(e) => set(i, { location_id: e.target.value })}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {nameOf(p, p.id)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Value (today&apos;s $)</span>
              <input
                type="number"
                aria-label={`Property ${n} value`}
                value={x.value}
                onChange={(e) => set(i, { value: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Growth (blank: inflation)</span>
              <input
                type="number"
                step="0.001"
                aria-label={`Property ${n} growth`}
                value={x.growth ?? ""}
                onChange={(e) => set(i, { growth: e.target.value === "" ? null : e.target.value })}
              />
            </label>
            <AssessedField
              label="Assessed / market value (%)"
              ariaLabel={`Property ${n} assessed ratio`}
              ratio={x.assessed_ratio}
              onRatio={(r) => set(i, { assessed_ratio: r })}
            />
            <label className="field">
              <span>Sold in (blank: never)</span>
              <input
                type="number"
                aria-label={`Property ${n} sold year`}
                value={x.sold_year ?? ""}
                onChange={(e) =>
                  set(i, { sold_year: e.target.value === "" ? null : Number(e.target.value) })
                }
              />
            </label>
            <label className="field">
              <span>Rented out</span>
              <input
                type="checkbox"
                aria-label={`Property ${n} rented`}
                checked={x.rented ?? false}
                onChange={(e) => set(i, { rented: e.target.checked })}
              />
            </label>
            <button
              type="button"
              className="secondary"
              aria-label={`Remove property ${n}`}
              onClick={() => onChange({ ...scenario, properties: list.filter((_, j) => j !== i) })}
            >
              Remove
            </button>
          </div>
        );
      })}
      <button type="button" disabled={profiles.length === 0} onClick={add}>
        Add a property
      </button>
      <p className="help">
        Taxed at the property&apos;s own location profile&apos;s property-tax rate on its value,
        every year it is owned, wherever you live. No homeowner exemption (it is not your primary
        residence). Add the location to this plan first. A rented property is not taxed here (rental
        income is not modelled). Sale and sale proceeds are not modelled; at death the property
        passes to the heirs at market value with a step-up in basis.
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
export function TimelineComparePanel({ scenario }: { scenario: Scenario }) {
  const profiles = scenario.locations ?? [];
  const candidates: TimelineCandidate[] = [];
  if (scenario.location_timeline?.length)
    candidates.push({ label: "Plan timeline", timeline: scenario.location_timeline });
  for (const p of profiles)
    candidates.push({
      label: `${nameOf(p, p.id)} throughout`,
      timeline: [{ location_id: p.id, start_year: scenario.start_year }],
    });
  const us = profiles.find((p) => p.us_resident);
  if (us)
    for (const p of profiles.filter((x) => !x.us_resident))
      candidates.push({
        label: `${nameOf(us, us.id)} to 2035, then ${nameOf(p, p.id)}`,
        timeline: [
          { location_id: us.id, start_year: scenario.start_year },
          { location_id: p.id, start_year: 2036 },
        ],
      });
  const run = useMutation({ mutationFn: () => compareTimelines(scenario, candidates) });
  return (
    <section aria-label="Compare locations">
      <h3>Compare location timelines</h3>
      <p className="help">
        The same plan under each timeline. A timeline that needs an unverified value is listed with
        the values to fill in the profile.
      </p>
      <button
        type="button"
        onClick={() => run.mutate()}
        disabled={run.isPending || !profiles.length}
      >
        {run.isPending ? "Comparing…" : "Compare timelines"}
      </button>
      {run.error && (
        <p role="alert" className="error">
          {run.error.message}
        </p>
      )}
      {run.data && (
        <>
          <p>{run.data.reason}</p>
          <div className="table-wrap">
            <table className="mini">
              <thead>
                <tr>
                  <th scope="col">Timeline</th>
                  <th scope="col">US tax</th>
                  <th scope="col">Local tax</th>
                  <th scope="col">Credits</th>
                  <th scope="col">Health abroad</th>
                  <th scope="col">Asset taxes</th>
                  <th scope="col">Spending</th>
                  <th scope="col">ACA credit</th>
                  <th scope="col">IRMAA</th>
                  <th scope="col">After-tax ending</th>
                </tr>
              </thead>
              <tbody>
                {run.data.rows.map((r) => (
                  <tr key={r.label}>
                    <th scope="row" title={labelOf(r.timeline, profiles)}>
                      {r.label}
                    </th>
                    {r.ran ? (
                      [
                        r.lifetime_us_tax,
                        r.lifetime_local_tax,
                        r.lifetime_foreign_tax_credit,
                        r.lifetime_local_health_cost,
                        r.lifetime_asset_tax,
                        r.lifetime_spending,
                        r.lifetime_aca_credit,
                        r.lifetime_irmaa_surcharge,
                        r.after_tax_ending_balance,
                      ].map((v, i) => <td key={i}>{money(Number(v))}</td>)
                    ) : (
                      <td colSpan={9} className="warn">
                        Blocked: {r.blocked_paths.join("; ") || r.blocked}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
