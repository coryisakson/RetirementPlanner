import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { fetchSample, runProjection, type ProjectionResult, type Scenario } from "./api";
import BalanceChart from "./BalanceChart";
import { money } from "./format";
import ScenarioForm from "./ScenarioForm";
import YearTable from "./YearTable";

function Summary({ result, real }: { result: ProjectionResult; real: boolean }) {
  const s = result.summary;
  const ss = Object.entries(s.social_security_start)
    .map(([who, y]) => `${who} ${y ?? "—"}`)
    .join(", ");
  return (
    <dl className="tiles" aria-label="Projection summary">
      <div>
        <dt>Lifetime federal tax</dt>
        <dd>{money(Number(s.lifetime_federal_tax))}</dd>
      </div>
      <div>
        <dt>Ending balance ({result.end_year})</dt>
        <dd>{money(Number(real ? s.ending_balance_real : s.ending_balance))}</dd>
      </div>
      <div>
        <dt>Shortfall years</dt>
        <dd>
          {s.shortfall_years.length === 0
            ? "None"
            : `${s.shortfall_years.length} (from ${s.shortfall_years[0]})`}
        </dd>
      </div>
      <div>
        <dt>First RMD year</dt>
        <dd>{s.first_rmd_year ?? "None"}</dd>
      </div>
      <div>
        <dt>Social Security starts</dt>
        <dd>{ss || "—"}</dd>
      </div>
    </dl>
  );
}

function Editor({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState<Scenario>(initial);
  const [real, setReal] = useState(false);
  const run = useMutation({ mutationFn: runProjection });
  const result = run.data;

  return (
    <div className="projection">
      <ScenarioForm scenario={scenario} onChange={setScenario} />
      <div className="actions">
        <button type="button" onClick={() => run.mutate(scenario)} disabled={run.isPending}>
          {run.isPending ? "Running…" : "Run projection"}
        </button>
        <button type="button" className="secondary" onClick={() => setScenario(initial)}>
          Reset to sample
        </button>
        <fieldset className="toggle">
          <legend className="visually-hidden">Dollars</legend>
          <label>
            <input type="radio" name="dollars" checked={!real} onChange={() => setReal(false)} />
            Nominal
          </label>
          <label>
            <input type="radio" name="dollars" checked={real} onChange={() => setReal(true)} />
            Real (start-year $)
          </label>
        </fieldset>
      </div>
      <p className="muted">
        Inputs are not saved yet (saving and snapshots come in a later build step).
      </p>
      {run.error && (
        <p role="alert" className="error">
          {run.error.message}
        </p>
      )}
      {result && (
        <section aria-label="Results">
          <h2>{result.scenario_name || "Projection"}</h2>
          <p className="muted">
            {result.start_year}–{result.end_year}, returns {result.return_path}, inflation{" "}
            {(Number(result.inflation) * 100).toFixed(1)}%. Years after the last verified tax year
            use projected (inflation-indexed) rules.
          </p>
          <Summary result={result} real={real} />
          <BalanceChart rows={result.rows} accounts={scenario.accounts} real={real} />
          <YearTable rows={result.rows} real={real} />
        </section>
      )}
    </div>
  );
}

export default function ProjectionPage() {
  const sample = useQuery({ queryKey: ["projection-sample"], queryFn: fetchSample });
  if (sample.isPending) return <p>Loading the sample scenario…</p>;
  if (sample.error) return <p role="alert">Could not load the sample: {sample.error.message}</p>;
  return <Editor initial={sample.data} />;
}
