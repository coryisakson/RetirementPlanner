import { useState } from "react";
import type { ProjectionResult, Scenario } from "./api";
import { notEnteredByPerson } from "./BudgetTotals";
import { housingNotices, locationNotice } from "./costWarnings";
import {
  BUCKET_LABEL,
  BUCKETS,
  costScopes,
  sumCosts,
  type Bucket,
  type CostTotals,
} from "./costBuckets";
import { money } from "./format";

const dollars = (cents: number) => money(cents / 100);

/** Sub-lines of a bucket (↳), skipping zero ones except the first of each bucket. */
function subLines(b: Bucket, t: CostTotals): [string, number][] {
  const l = t.lines;
  const all: Record<Bucket, [string, number][]> = {
    living: [],
    health: [
      ["premiums the planner calculates", l.premiumsCalculated],
      ["premiums you entered", l.premiumsEntered],
      ["out-of-pocket", l.outOfPocket],
      ["health care abroad", l.healthAbroad],
    ],
    housing: [
      ["mortgage payments", l.mortgage],
      ["escrow", l.escrow],
      ["property tax", l.propertyTax],
    ],
    taxes: [
      ["federal", l.federal],
      ["state / local, after foreign credit", l.stateLocal],
      ["asset taxes", l.assetTaxes],
    ],
    other: [],
  };
  return all[b].filter(([, v], i) => v !== 0 || (b === "taxes" && i === 0));
}

const MATH: [string, string][] = [
  ["Living", "spending strategy or indexed spending, plus a location living-cost change"],
  [
    "Health care",
    "ACA premium after credit + Medicare Part B + IRMAA + premiums you entered + out-of-pocket + health care abroad",
  ],
  [
    "Housing",
    "mortgage payments + escrow + property tax on the home (and a foreign home), as far as the year rows show it",
  ],
  [
    "Taxes",
    "federal tax (with NIIT and early-withdrawal tax) + state/local tax − foreign tax credit + asset taxes",
  ],
  ["Other", "one-time items + inheritance tax the survivor owes"],
];

/** The Overview card "Where the money goes": the five cost buckets, summed from the year rows
 * (nothing is recomputed), for the whole projection or one milestone year. It lists what the
 * planner leaves out or counts twice, so the total is not read as complete. */
export default function WhereMoneyGoes({
  result,
  real,
  scenario,
  onOpenTab,
  onOpenInput,
}: {
  result: ProjectionResult;
  real: boolean;
  scenario?: Scenario;
  onOpenTab: (id: string) => void;
  onOpenInput: (id: string) => void;
}) {
  const [pick, setPick] = useState("lifetime");
  const scopes = costScopes(result);
  if (scopes.length === 0) return null;
  const scope = scopes.find((s) => s.key === pick) ?? scopes[0];
  const t = sumCosts(scope.rows, real);
  const unit = real ? "today's $" : "nominal $";

  const notices = scenario ? [locationNotice(scenario), ...housingNotices(scenario)] : [];
  const location = notices.find((n) => n?.key === "location-no-timeline");
  const notEntered = [...new Set(scope.rows.flatMap((r) => r.health_not_entered ?? []))];
  const unknown = [...new Set(scope.rows.flatMap((r) => r.unknown_costs ?? []))];
  const doubled = notices.some((n) => n?.key === "escrow-double-count");
  const incomplete =
    notices.some((n) => n && n.key !== "escrow-double-count") ||
    notEntered.length > 0 ||
    unknown.length > 0;
  const share = (v: number) => (t.total > 0 ? Math.round((v / t.total) * 100) : 0);

  return (
    <section className="ov-costs" aria-label="Where the money goes">
      <div className="ov-costs-head">
        <h3>Where the money goes</h3>
        <div className="ov-costs-scope" role="group" aria-label="Period">
          {scopes.map((s) => (
            <button
              key={s.key}
              type="button"
              className="secondary"
              aria-pressed={s.key === scope.key}
              onClick={() => setPick(s.key)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      <p className="ov-costs-total" data-testid="costs-total">
        {scope.key === "lifetime"
          ? "Lifetime yearly costs"
          : `Yearly costs, ${scope.label.toLowerCase()}`}{" "}
        <strong>{dollars(t.total)}</strong>{" "}
        <span className="muted small">
          ({scope.span}, {unit})
        </span>
      </p>
      {incomplete && (
        <p className="muted small" data-testid="costs-incomplete">
          ⚠ Not everything is counted: see the notes below.
        </p>
      )}
      {doubled && !incomplete && (
        <p className="muted small" data-testid="costs-doubled">
          ⚠ One cost is counted twice: see the note below.
        </p>
      )}
      <div className="ov-costs-bar" role="img" aria-label="Share of yearly costs by bucket">
        {BUCKETS.filter((b) => t.buckets[b] > 0).map((b) => (
          <span
            key={b}
            className={`ov-costs-seg ov-costs-${b}`}
            style={{ flexGrow: t.buckets[b] }}
            title={`${BUCKET_LABEL[b]} ${dollars(t.buckets[b])}`}
          />
        ))}
      </div>
      <ul className="ov-costs-list" aria-label="Cost buckets">
        {BUCKETS.map((b) => {
          const subs = subLines(b, t);
          return (
            <li key={b} data-testid={`costs-${b}`}>
              <span className={`ov-costs-key ov-costs-${b}`} aria-hidden="true" />
              <span className="ov-costs-name">{BUCKET_LABEL[b]}</span>
              <span className="ov-costs-amt">{dollars(t.buckets[b])}</span>
              <span className="ov-costs-pct">{share(t.buckets[b])}%</span>
              {(subs.length > 0 || (b === "taxes" && location)) && (
                <span className="ov-costs-sub muted small">
                  {subs.map(([k, v]) => `${k} ${dollars(v)}`).join(" · ")}
                  {b === "taxes" && location && (
                    <>
                      {subs.length > 0 ? " · " : ""}
                      {scenario?.location?.name || "Local"} income tax not calculated ⚠
                    </>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="muted small" data-testid="costs-cliff">
        Income-cliff effect inside Health care: {dollars(t.cliffAca + t.cliffIrmaa)} (ACA{" "}
        {dollars(t.cliffAca)}, IRMAA {dollars(t.cliffIrmaa)}). It is already in the figures above
        and is not added again.{" "}
        <button type="button" className="link" onClick={() => onOpenTab("cliffs")}>
          Details
        </button>
      </p>
      {notices.filter(Boolean).map((n) => (
        <p key={n!.key} className="warn" role="note" aria-label={`Costs note: ${n!.key}`}>
          ⚠ {n!.text}{" "}
          <button type="button" className="link" onClick={() => onOpenInput(n!.tab)}>
            Open
          </button>
        </p>
      ))}
      {notEntered.length > 0 && (
        <p className="warn" role="note" data-testid="costs-not-entered">
          ⚠ Not entered, counted as $0:
          <ul>
            {notEnteredByPerson(notEntered).map((p) => (
              <li key={p.who}>
                <strong>{p.who}</strong>, {p.text}
              </li>
            ))}
          </ul>
          <button type="button" className="link" onClick={() => onOpenInput("health")}>
            Open Health
          </button>
        </p>
      )}
      {unknown.length > 0 && (
        <p className="warn" role="note" data-testid="costs-unknown">
          ⚠ Left out because an input is blank: {unknown.join("; ")}.
        </p>
      )}
      <details className="ov-costs-math">
        <summary>Show the math</summary>
        <p className="small">
          Yearly costs = Living + Health care + Housing + Taxes + Other, added up over{" "}
          {scope.rows.length} year{scope.rows.length === 1 ? "" : "s"} ({scope.span}) from each
          year&apos;s own result row (its total budget).
          {real
            ? " Each year is divided by its inflation factor to give today's dollars."
            : ""}{" "}
          Contributions and reinvestment are not costs. Estate tax and the heirs&apos; tax are not
          included.
        </p>
        <ul className="small">
          {MATH.map(([k, v]) => (
            <li key={k}>
              <strong>{k}:</strong> {v}.
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
