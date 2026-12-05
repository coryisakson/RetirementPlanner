import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  compareTimelines,
  listLocations,
  type LocationProfile,
  type LocationSegment,
  type MortgagePlan,
  type MortgagePolicy,
  type Scenario,
  type TimelineCandidate,
} from "./api";
import { FeieSegmentFields } from "./FeiePanel";
import { money } from "./format";
import { ProfileFacts } from "./ProfileFacts";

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

/** Timeline editor, plan copies of location profiles, FX, regime checklist, mortgage and home. */
export function LocationPanel({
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
  const m = scenario.mortgage ?? null;
  const setM = (next: Partial<MortgagePlan>) =>
    onChange({ ...scenario, mortgage: { ...(m ?? NEW_MORTGAGE), ...next } });

  return (
    <fieldset className="strategy" aria-label="Locations and mortgage">
      <legend>Locations and mortgage</legend>
      <p className="help">
        Where you live each year. US federal tax is always computed; the profile in force adds local
        tax, special regimes, health and living costs. With no timeline every year uses the
        plan&apos;s US location as before. Profiles are copied into the plan and saved with it.
      </p>
      <h4>Profiles in this plan</h4>
      <ul>
        {profiles.map((p) => (
          <li key={p.id}>
            {nameOf(p, p.id)} ({p.country}, {p.currency ?? "USD"})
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
          </li>
        ))}
      </ul>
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

      <h4>Mortgage</h4>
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
      <h4>Home (property taxes)</h4>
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
          <label className="field">
            <span>Located at</span>
            <select
              value={scenario.home.location_id}
              onChange={(e) =>
                onChange({ ...scenario, home: { ...scenario.home!, location_id: e.target.value } })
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
