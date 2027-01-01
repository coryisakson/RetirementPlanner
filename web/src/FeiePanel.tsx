import {
  type FeieClaim,
  type FeieTest,
  type LocationProfile,
  type LocationSegment,
  type ProjectionResult,
  type Scenario,
} from "./api";
import { Check, Field } from "./FormFields";
import { money } from "./format";
import { personNames } from "./labels";
import type { Owner } from "./medical";
import NumberInput from "./NumberInput";

const TESTS: [FeieTest, string][] = [
  ["auto", "Automatic (bona fide residence with a whole calendar year abroad)"],
  ["bona_fide_residence", "Bona fide residence"],
  ["physical_presence", "Physical presence (330 full days in 12 months)"],
];

export const REVOCATION_NOTE =
  "IRC 911(e): once made, the election applies to that year and every later year until you " +
  "revoke it. After revoking you cannot choose it again for 5 tax years without IRS consent. " +
  "Unchecking the box after a later move abroad is treated as a revocation and flagged.";

export const EARNED_ONLY =
  "FEIE only excludes foreign EARNED income (wages and self-employment income for work done " +
  "while living there). It never covers pensions, 401(k)/IRA withdrawals, Social Security, " +
  "interest, dividends, capital gains or rent.";

/** The last year of the segment (the year before the next segment starts, or the plan end). */
function segmentYears(s: Scenario, i: number): [number, number] {
  const t = s.location_timeline ?? [];
  const end = i + 1 < t.length ? t[i + 1].start_year - 1 : (s.end_year ?? Infinity);
  return [t[i].start_year, end];
}

/** True when the person has wages in some year of the segment (wages entered and not yet
 * retired by the segment's first year). */
export function worksDuring(s: Scenario, owner: Owner, i: number): boolean {
  const p = owner === "taxpayer" ? s.taxpayer : s.spouse;
  if (!p || !Number(p.wages)) return false;
  const [start, end] = segmentYears(s, i);
  if (end < start) return false;
  const retired = p.retirement_date ? Number(p.retirement_date.slice(0, 4)) : null;
  return retired === null || retired >= start;
}

/** Per-person Form 2555 checkboxes on one timeline segment abroad. */
export function FeieSegmentFields({
  scenario,
  index,
  profile,
  onChange,
}: {
  scenario: Scenario;
  index: number;
  profile: LocationProfile | undefined;
  onChange: (seg: LocationSegment) => void;
}) {
  const seg = (scenario.location_timeline ?? [])[index];
  if (!seg || !profile || profile.us_resident) return null;
  const names = personNames(scenario);
  const people: [Owner, string][] = [["taxpayer", names.taxpayer]];
  if (scenario.spouse) people.push(["spouse", names.spouse]);
  // Only for someone with wages in these years (most people abroad are retired); a claim already
  // saved stays visible so it can be seen and unticked.
  const claimed = Object.values(seg.feie ?? {}).some((c) => c?.claim_feie);
  if (!claimed && !people.some(([owner]) => worksDuring(scenario, owner, index))) return null;
  const set = (owner: Owner, next: Partial<FeieClaim>) => {
    const cur: FeieClaim = seg.feie?.[owner] ?? { claim_feie: false };
    onChange({ ...seg, feie: { ...(seg.feie ?? {}), [owner]: { ...cur, ...next } } });
  };
  const earlier = (owner: Owner) =>
    (scenario.location_timeline ?? []).slice(0, index).some((s) => s.feie?.[owner]?.claim_feie);
  return (
    <fieldset className="feie" aria-label={`Move ${index + 1} FEIE`}>
      <legend>Foreign earned income exclusion (Form 2555)</legend>
      {people.map(([owner, who]) => {
        const c: FeieClaim = seg.feie?.[owner] ?? { claim_feie: false };
        const works = worksDuring(scenario, owner, index);
        return (
          <div key={owner} className="feie-person">
            <Check
              label={`${who}: Claim foreign earned income exclusion (Form 2555)`}
              help="feie.claim"
              ariaLabel={`${who}: claim foreign earned income exclusion (Form 2555), move ${index + 1}`}
              checked={c.claim_feie}
              onChange={(on) => set(owner, { claim_feie: on })}
            />
            {c.claim_feie && !works && (
              <p role="alert" className="warn">
                {who} has no wages in these years (retired or no wages entered): checking the box
                excludes $0 and changes nothing. {EARNED_ONLY}
              </p>
            )}
            {!c.claim_feie && earlier(owner) && (
              <p className="warn">
                Unchecked after an earlier move with FEIE: this revokes the election (IRC 911(e)).
              </p>
            )}
            {c.claim_feie && (
              <div className="row">
                <Check
                  label="also housing exclusion"
                  help="feie.housing"
                  ariaLabel={`${who}: also housing exclusion, move ${index + 1}`}
                  checked={c.claim_housing_exclusion ?? false}
                  onChange={(on) => set(owner, { claim_housing_exclusion: on })}
                />
                {c.claim_housing_exclusion && (
                  <Field
                    label={`Housing expenses a year (${profile.currency ?? "USD"}, today's amount)`}
                    help="feie.housing_expenses"
                  >
                    <NumberInput
                      min={0}
                      value={c.housing_expenses ?? "0"}
                      onValue={(_, text) => set(owner, { housing_expenses: text })}
                    />
                  </Field>
                )}
                <Field label="Qualifying test" help="feie.test">
                  <select
                    aria-label={`${who}: qualifying test, move ${index + 1}`}
                    value={c.test ?? "auto"}
                    onChange={(e) => set(owner, { test: e.target.value as FeieTest })}
                  >
                    {TESTS.map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Arrival date (blank: Jan 1)" help="feie.arrival">
                  <input
                    type="date"
                    value={c.arrival_date ?? ""}
                    onChange={(e) => set(owner, { arrival_date: e.target.value || null })}
                  />
                </Field>
                <Field label="Departure date (blank: end of stay)" help="feie.departure">
                  <input
                    type="date"
                    value={c.departure_date ?? ""}
                    onChange={(e) => set(owner, { departure_date: e.target.value || null })}
                  />
                </Field>
                {(c.test ?? "auto") !== "bona_fide_residence" && (
                  <Field
                    label="Full days abroad in 12 months (blank: every day of the stay)"
                    help="feie.full_days"
                  >
                    <NumberInput
                      nullable
                      inputMode="numeric"
                      min={0}
                      max={366}
                      value={c.physical_presence_full_days}
                      onValue={(n) => set(owner, { physical_presence_full_days: n })}
                    />
                  </Field>
                )}
              </div>
            )}
          </div>
        );
      })}
      <details className="fold feie-why">
        <summary>Why?</summary>
        <p className="help">
          {EARNED_ONLY} The rest of your income is taxed at the rates it would have with the
          excluded income included (stacking), and no foreign tax credit is allowed on the foreign
          tax on excluded income (simplified pro rata). Excluded wages are not compensation for IRA
          or Roth IRA contributions. Housing uses the IRS notice limit for{" "}
          {profile.feie_housing_location ?? "this place (general limit)"}.
        </p>
        <p className="help">{REVOCATION_NOTE}</p>
      </details>
    </fieldset>
  );
}

/** Per year: what Form 2555 excluded and the tax with vs without it (same withdrawals). */
export function FeieResults({
  result,
  names,
}: {
  result: ProjectionResult;
  names: Record<string, string>;
}) {
  const rows = result.rows.filter((r) => r.feie);
  if (!rows.length) return null;
  return (
    <section aria-label="Foreign earned income exclusion">
      <h3>Foreign earned income exclusion (Form 2555)</h3>
      <p className="help">
        {EARNED_ONLY} &quot;Without&quot; re-figures the same year with no Form 2555; tax saved =
        (federal tax − foreign tax credit + local costs) without, less with. Use the comparison
        page&apos;s &quot;tax with vs without FEIE&quot; for the whole plan re-run.
      </p>
      <div className="table-wrap">
        <table className="mini">
          <thead>
            <tr>
              <th scope="col">Year</th>
              <th scope="col">FEIE excludes</th>
              <th scope="col">Stacking effect</th>
              <th scope="col">Federal tax with / without</th>
              <th scope="col">Foreign tax credit with / without</th>
              <th scope="col">Tax saved</th>
              <th scope="col">Form 2555 per person</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const f = r.feie!;
              return (
                <tr key={r.year}>
                  <th scope="row">{r.year}</th>
                  <td data-testid={`feie-excluded-${r.year}`}>
                    FEIE excludes {money(Number(f.excluded))} this year
                  </td>
                  <td>{money(Number(f.stacking_effect))}</td>
                  <td>
                    {money(Number(f.federal_tax))} / {money(Number(f.federal_tax_without))}
                  </td>
                  <td>
                    {money(Number(f.foreign_tax_credit))} /{" "}
                    {money(Number(f.foreign_tax_credit_without))}
                  </td>
                  <td>{money(Number(f.tax_saved))}</td>
                  <td>
                    {f.people.map((p) => (
                      <details key={p.owner}>
                        <summary>
                          {names[p.owner] || p.owner}: {money(Number(p.total_exclusion))}
                          {p.warning && <span className="warn"> ⚠</span>}
                        </summary>
                        {p.warning && <p className="warn">{p.warning}</p>}
                        <ul className="muted">
                          <li>
                            Test: {p.test.replace(/_/g, " ")};{" "}
                            {p.eligible ? "qualifies" : "does not qualify"}
                          </li>
                          <li>
                            Days qualified: {p.qualifying_days} of {p.days_in_year}
                          </li>
                          <li>
                            Foreign earned income (line 27):{" "}
                            {money(Number(p.foreign_earned_income))}
                          </li>
                          <li>Limit, prorated (line 40): {money(Number(p.limit))}</li>
                          <li>Exclusion (line 42): {money(Number(p.exclusion))}</li>
                          <li>Housing exclusion (line 36): {money(Number(p.housing_exclusion))}</li>
                          <li>Housing deduction (line 50): {money(Number(p.housing_deduction))}</li>
                          <li>Total (line 45): {money(Number(p.total_exclusion))}</li>
                          <li>
                            Not IRA compensation: {money(Number(p.ira_compensation_excluded))}
                          </li>
                        </ul>
                      </details>
                    ))}
                    {f.notes.map((n) => (
                      <p key={n} className="muted">
                        {n}
                      </p>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
