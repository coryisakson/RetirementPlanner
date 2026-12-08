import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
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
} from "./api";
import { FeieSegmentFields } from "./FeiePanel";
import { money } from "./format";
import { ProfileFacts } from "./ProfileFacts";
import RepeatingList from "./RepeatingList";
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
  const setTimeline = (t: LocationSegment[]) => onChange({ ...scenario, location_timeline: t });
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
      <RepeatingList<LocationSegment>
        label="Location timeline"
        noun="segment"
        addLabel="Add segment"
        addDisabled={profiles.length === 0}
        items={timeline}
        onChange={setTimeline}
        sort={(t) => [...t].sort((x, y) => x.start_year - y.start_year)}
        itemName={(seg, i) => `Segment ${i + 1}, from ${seg.start_year}`}
        columns={[
          { header: "From year", cell: (seg) => seg.start_year },
          {
            header: "Until year",
            cell: (_seg, i, all) =>
              i + 1 < all.length ? all[i + 1].start_year - 1 : "end of plan",
          },
          {
            header: "Lives at",
            cell: (seg) =>
              byId[seg.location_id]
                ? nameOf(byId[seg.location_id], seg.location_id)
                : seg.location_id,
          },
        ]}
        warn={(seg) => (byId[seg.location_id] ? null : "Its location is not in this plan")}
        empty="No timeline: US location every year. Add a segment to say where you live from a given year."
        newItem={() => ({
          location_id: profiles[0]?.id ?? "",
          start_year: timeline.length
            ? timeline[timeline.length - 1].start_year + 5
            : scenario.start_year,
        })}
        duplicate={(seg) => ({ ...structuredClone(seg), start_year: seg.start_year + 5 })}
        renderEditor={(seg, update, i, remove) => (
          <div>
            <div className="row">
              <label className="field">
                <span>From year</span>
                <input
                  type="number"
                  aria-label={`Segment ${i + 1} start year`}
                  value={seg.start_year}
                  onChange={(e) => update({ ...seg, start_year: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                <span>Live at</span>
                <select
                  aria-label={`Segment ${i + 1} location`}
                  value={seg.location_id}
                  onChange={(e) => update({ ...seg, location_id: e.target.value })}
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {nameOf(p, p.id)}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="secondary" onClick={remove}>
                Remove
              </button>
            </div>
            {byId[seg.location_id]?.country === "DE" && (
              <label className="check">
                <input
                  type="checkbox"
                  aria-label={`Segment ${i + 1} SOFA exemption`}
                  checked={seg.sofa_exemption ?? false}
                  onChange={(e) => update({ ...seg, sofa_exemption: e.target.checked })}
                />
                SOFA exemption (no local health premiums or German income tax for these years)
              </label>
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
          <>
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

const SALE_HELP = {
  basis:
    "What you paid plus improvements, in today's dollars (not inflated). Blank: today's value, " +
    "so only growth from now on is a gain. A loss is not taxed and not carried over.",
  costs: "Agent and closing costs, as a share of the sale price (0 to 20%).",
  to:
    "The account that receives the net proceeds (price - costs - the tax the gain causes) at " +
    "the end of the sale year. Default: your first taxable account, else a cash account.",
  primary:
    "The IRC 121 exclusion ($250,000, $500,000 joint) is taken on the gain when this is your " +
    "primary residence. The 2-of-5-year test is not checked.",
};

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
  help: string;
  onValue: (v: string) => void;
}) {
  const toShown = (v: string | undefined) =>
    String(Number((Number(v ?? fallback) * 100).toFixed(2)));
  const shown = toShown(value);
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
        step="0.5"
        min={min}
        max={max}
        aria-label={ariaLabel}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const pct = Number(e.target.value);
          if (e.target.value !== "" && pct >= min && pct <= max) {
            const v = String(Number((pct / 100).toFixed(4)));
            setSeen(toShown(v));
            onValue(v);
          }
        }}
      />
      <small className="help">{help}</small>
    </label>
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
        <label className="field">
          <span>Cost basis (today&apos;s $, blank: value)</span>
          <input
            type="number"
            aria-label={`${name} cost basis`}
            value={x.purchase_basis ?? ""}
            onChange={(e) =>
              onSet({ purchase_basis: e.target.value === "" ? null : e.target.value })
            }
          />
          <small className="help">{SALE_HELP.basis}</small>
        </label>
        <PctField
          label="Selling costs (%)"
          ariaLabel={`${name} selling costs`}
          value={x.selling_cost_pct}
          fallback="0.06"
          min={0}
          max={20}
          help={SALE_HELP.costs}
          onValue={(v) => onSet({ selling_cost_pct: v })}
        />
        <label className="field">
          <span>Proceeds go to</span>
          <select
            aria-label={`${name} proceeds account`}
            value={x.sale_proceeds_to ?? ""}
            onChange={(e) =>
              onSet({ sale_proceeds_to: e.target.value === "" ? null : e.target.value })
            }
          >
            <option value="">First taxable (else cash) account</option>
            {sinks.map((a) => (
              <option key={a.account.id} value={a.account.id}>
                {a.account.name || a.account.id}
              </option>
            ))}
          </select>
          <small className="help">{SALE_HELP.to}</small>
        </label>
        {home && (
          <label className="field">
            <span>Sold in (blank: never)</span>
            <input
              type="number"
              aria-label={`${name} sold year`}
              value={x.sold_year ?? ""}
              onChange={(e) =>
                onSet({ sold_year: e.target.value === "" ? null : Number(e.target.value) })
              }
            />
          </label>
        )}
        {home && (
          <label className="field">
            <span>Primary residence</span>
            <input
              type="checkbox"
              aria-label={`${name} primary residence`}
              checked={(x as HomePlan).primary_residence ?? true}
              onChange={(e) => onSet({ primary_residence: e.target.checked })}
            />
            <small className="help">{SALE_HELP.primary}</small>
          </label>
        )}
      </div>
      <p className="help">
        Takes effect with a &quot;sold in&quot; year: price = the value in that year; the gain is
        taxed as long-term capital gain with your other income that year (brackets, NIIT, state). No
        property tax, rent or estate value after the sale. Not modelled: IRC 1031 exchanges, foreign
        tax on the gain, and where you live after selling the home.
      </p>
    </Collapsible>
  );
}

const RENTAL_HELP = {
  rent: "Monthly rent in today's dollars. 0 keeps the old behaviour: no income and no property tax.",
  growth: "Rent growth a year. Blank: inflation.",
  vacancy: "Share of the year the property is empty (0 to 100%).",
  expenses:
    "Maintenance, insurance and management a year in today's dollars, indexed with inflation. " +
    "Property tax is added automatically and is deductible.",
  depreciate: "Straight line over 27.5 years, a full year every year of rental (no proration).",
  basis: "Building share to depreciate. Blank: 80% of the cost basis (or the value).",
};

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
        <label className="field">
          <span>Monthly rent (today&apos;s $)</span>
          <input
            type="number"
            aria-label={`${name} monthly rent`}
            value={x.monthly_rent ?? "0"}
            onChange={(e) => onSet({ monthly_rent: e.target.value })}
          />
          <small className="help">{RENTAL_HELP.rent}</small>
        </label>
        <label className="field">
          <span>Rent growth (blank: inflation)</span>
          <input
            type="number"
            step="0.001"
            aria-label={`${name} rent growth`}
            value={x.rent_growth ?? ""}
            onChange={(e) => onSet({ rent_growth: e.target.value === "" ? null : e.target.value })}
          />
          <small className="help">{RENTAL_HELP.growth}</small>
        </label>
        <PctField
          label="Vacancy (%)"
          ariaLabel={`${name} vacancy`}
          value={x.vacancy_pct}
          fallback="0.05"
          min={0}
          max={100}
          help={RENTAL_HELP.vacancy}
          onValue={(v) => onSet({ vacancy_pct: v })}
        />
        <label className="field">
          <span>Expenses a year (today&apos;s $)</span>
          <input
            type="number"
            aria-label={`${name} rental expenses`}
            value={x.rental_expenses_annual ?? "0"}
            onChange={(e) => onSet({ rental_expenses_annual: e.target.value })}
          />
          <small className="help">{RENTAL_HELP.expenses}</small>
        </label>
        <label className="field">
          <span>Depreciate</span>
          <input
            type="checkbox"
            aria-label={`${name} depreciate`}
            checked={x.depreciate ?? true}
            onChange={(e) => onSet({ depreciate: e.target.checked })}
          />
          <small className="help">{RENTAL_HELP.depreciate}</small>
        </label>
        <label className="field">
          <span>Depreciable basis (blank: 80%)</span>
          <input
            type="number"
            aria-label={`${name} depreciable basis`}
            value={x.depreciable_basis ?? ""}
            onChange={(e) =>
              onSet({ depreciable_basis: e.target.value === "" ? null : e.target.value })
            }
          />
          <small className="help">{RENTAL_HELP.basis}</small>
        </label>
      </div>
      <p className="help">
        Net rental income = rent less vacancy, expenses, property tax and depreciation, taxed as
        ordinary income (not earned income, no payroll tax) and counted for the net investment
        income tax. A loss is allowed up to $25,000 (less half of income over $100,000), the rest is
        carried forward and released when the last rental is sold. Depreciation taken is taxed as
        ordinary income at the sale (no 25% cap). Needs &quot;Rented out&quot; on and rent above 0;
        foreign tax is not modelled.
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
  const profiles = scenario.locations ?? [];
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
            location_id: profiles[0].id,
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
                <label className="field">
                  <span>Label</span>
                  <input
                    aria-label={`Property ${n} label`}
                    value={x.label}
                    onChange={(e) => set({ label: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Located at</span>
                  <select
                    aria-label={`Property ${n} located at`}
                    value={x.location_id}
                    onChange={(e) => set({ location_id: e.target.value })}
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
                    onChange={(e) => set({ value: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Growth (blank: inflation)</span>
                  <input
                    type="number"
                    step="0.001"
                    aria-label={`Property ${n} growth`}
                    value={x.growth ?? ""}
                    onChange={(e) => set({ growth: e.target.value === "" ? null : e.target.value })}
                  />
                </label>
                <AssessedField
                  label="Assessed / market value (%)"
                  ariaLabel={`Property ${n} assessed ratio`}
                  ratio={x.assessed_ratio}
                  onRatio={(r) => set({ assessed_ratio: r })}
                />
                <label className="field">
                  <span>Sold in (blank: never)</span>
                  <input
                    type="number"
                    aria-label={`Property ${n} sold year`}
                    value={x.sold_year ?? ""}
                    onChange={(e) =>
                      set({ sold_year: e.target.value === "" ? null : Number(e.target.value) })
                    }
                  />
                </label>
                <label className="field">
                  <span>Rented out</span>
                  <input
                    type="checkbox"
                    aria-label={`Property ${n} rented`}
                    checked={x.rented ?? false}
                    onChange={(e) => set({ rented: e.target.checked })}
                  />
                </label>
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
        Taxed at the property&apos;s own location profile&apos;s property-tax rate on its value,
        every year it is owned, wherever you live. No homeowner exemption (it is not your primary
        residence). Add the location to this plan first. A rented property with no rent entered is
        not taxed here; with rent it is taxed and the rental income is modelled (see its Rental
        section). A sale year turns on the Sale section; at death an unsold property passes to the
        heirs at market value with a step-up in basis.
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
