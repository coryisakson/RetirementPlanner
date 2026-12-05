import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  discardDraft,
  fetchCumulativeSocialSecurity,
  getPlan,
  getVersion,
  planExportUrl,
  restoreVersion,
  runProjection,
  runVersion,
  saveDraft,
  saveVersion,
  type PlanDetail,
  type ProjectionResult,
  type Scenario,
  type VersionDetail,
} from "./api";
import BalanceChart from "./BalanceChart";
import CliffChart from "./CliffChart";
import ConversionChart from "./ConversionChart";
import { money, when } from "./format";
import { FeieResults } from "./FeiePanel";
import { LocationPanel, TimelineComparePanel } from "./LocationPanel";
import MonteCarloPanel from "./MonteCarloPanel";
import OptimizerPanel from "./OptimizerPanel";
import RecommendationsPanel from "./RecommendationsPanel";
import ScenarioForm from "./ScenarioForm";
import SocialSecurityChart from "./SocialSecurityChart";
import StrategyPanel from "./StrategyPanel";
import InheritancePanel from "./InheritancePanel";
import { ComparePanel, LeverPanel, StrategyResults } from "./StrategyViews";
import VersionHistory from "./VersionHistory";
import YearTable from "./YearTable";

/** Edits are autosaved to the server as the plan's draft after this pause (ms). */
export const DRAFT_DELAY_MS = 600;

/** JSON with sorted keys, so two scenarios compare equal regardless of key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v,
  );
}

function Summary({ result, real }: { result: ProjectionResult; real: boolean }) {
  const s = result.summary;
  const ss = Object.entries(s.social_security_start)
    .map(([who, y]) => `${who} ${y ?? "—"}`)
    .join(", ");
  return (
    <dl className="tiles" aria-label="Projection summary">
      <div>
        <dt>Strategy</dt>
        <dd className="small">{s.strategy}</dd>
      </div>
      <div>
        <dt>Lifetime federal tax</dt>
        <dd>{money(Number(s.lifetime_federal_tax))}</dd>
      </div>
      <div>
        <dt>Lifetime tax + cliff cost</dt>
        <dd>{money(Number(s.lifetime_tax_and_cliff_cost))}</dd>
      </div>
      <div>
        <dt>Strategy score (tax + IRMAA − ACA credit)</dt>
        <dd>{money(Number(s.score))}</dd>
      </div>
      <div>
        <dt>Roth conversions</dt>
        <dd>{money(Number(s.lifetime_conversions))}</dd>
      </div>
      <div>
        <dt>After-tax ending balance</dt>
        <dd>{money(Number(s.after_tax_ending_balance))}</dd>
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
        <dt>Lifetime cliff costs</dt>
        <dd>
          {money(Number(s.lifetime_cliff_costs))}
          <span className="muted">
            {" "}
            (lost ACA subsidy {money(Number(s.lifetime_aca_cliff_loss))}, IRMAA{" "}
            {money(Number(s.lifetime_irmaa_surcharge))})
          </span>
        </dd>
      </div>
      <div>
        <dt>ACA credits</dt>
        <dd>{money(Number(s.lifetime_aca_credit))}</dd>
      </div>
      <div>
        <dt>Years over the ACA cliff</dt>
        <dd>{s.over_aca_cliff_years.length === 0 ? "None" : s.over_aca_cliff_years.join(", ")}</dd>
      </div>
      <div>
        <dt>Medicaid-eligible years</dt>
        <dd>{s.medicaid_years.length === 0 ? "None" : s.medicaid_years.join(", ")}</dd>
      </div>
      <div>
        <dt>First RMD year</dt>
        <dd>{s.first_rmd_year ?? "None"}</dd>
      </div>
      <div>
        <dt>Social Security starts</dt>
        <dd>{ss || "—"}</dd>
      </div>
      <div>
        <dt>Net to heirs (after all tax)</dt>
        <dd>
          {s.net_to_heirs == null
            ? "—"
            : money(Number(real ? s.net_to_heirs_real : s.net_to_heirs))}
        </dd>
      </div>
      <div>
        <dt>Tax on heirs</dt>
        <dd>{s.tax_on_heirs == null ? "—" : money(Number(s.tax_on_heirs))}</dd>
      </div>
    </dl>
  );
}

function Editor({
  plan,
  version,
  initial,
  draftAt,
  onSaved,
  onDiscarded,
}: {
  plan: PlanDetail;
  version: VersionDetail;
  initial: Scenario;
  draftAt: string | null;
  onSaved: (n: number) => void;
  onDiscarded: () => void;
}) {
  const client = useQueryClient();
  const [scenario, setScenario] = useState<Scenario>(initial);
  const [real, setReal] = useState(false);
  const [note, setNote] = useState("");
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(draftAt);
  const [reopenedDraft] = useState(draftAt); // the draft found when this version was opened
  const dirty = canonical(scenario) !== canonical(version.scenario);
  const latest = plan.latest_version ?? version.number;

  // Autosave the work in progress to the server (not the browser), so it survives a closed tab.
  const draft = useMutation({
    mutationFn: (s: Scenario) => saveDraft(plan.id, s, version.number),
    onSuccess: (p) => {
      setDraftSavedAt(p.draft?.updated_at ?? null);
      client.setQueryData(["plan", plan.id], p);
    },
  });
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (!dirty) return;
    const t = setTimeout(() => draft.mutate(scenario), DRAFT_DELAY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-arm only when the inputs change
  }, [scenario]);

  const save = useMutation({
    mutationFn: () => saveVersion(plan.id, scenario, note),
    onSuccess: async (v) => {
      await client.invalidateQueries({ queryKey: ["plan", plan.id] });
      await client.invalidateQueries({ queryKey: ["plans"] });
      onSaved(v.number);
    },
  });
  const discard = useMutation({
    mutationFn: () => discardDraft(plan.id),
    onSuccess: (p) => {
      client.setQueryData(["plan", plan.id], p);
      onDiscarded();
    },
  });
  const run = useMutation({
    mutationFn: () => (dirty ? runProjection(scenario) : runVersion(plan.id, version.number)),
    onSuccess: () => setRanScenario(scenario),
  });
  const result = run.data;
  // Cumulative Social Security per claim age for the inputs that were run (no projection).
  const [ranScenario, setRanScenario] = useState<Scenario | null>(null);
  const cumulative = useQuery({
    queryKey: ["ss-cumulative", ranScenario && canonical(ranScenario)],
    queryFn: () => fetchCumulativeSocialSecurity(ranScenario!),
    enabled: ranScenario !== null,
    staleTime: Infinity,
    retry: false,
  });
  const margin = Number(scenario.health?.near_cliff_margin ?? "5000");
  const setMargin = (v: string) =>
    setScenario({
      ...scenario,
      health: {
        coverage: [],
        prior_magi: {},
        ...scenario.health,
        near_cliff_margin: v === "" ? "0" : v,
      },
    });

  let status: string;
  if (dirty) {
    status = draftSavedAt
      ? `Unsaved changes to version ${version.number}; draft kept on the server (${when(draftSavedAt)}).`
      : `Unsaved changes to version ${version.number}.`;
  } else if (version.number !== latest) {
    status = `Viewing version ${version.number} (latest is ${latest}). Save or restore to make it the latest.`;
  } else {
    status = `Saved as version ${version.number}.`;
  }

  return (
    <div className="projection">
      {reopenedDraft && dirty && (
        <p className="notice">
          Reopened your unsaved edits from {when(reopenedDraft)} (based on version {version.number}
          ).
        </p>
      )}
      <ScenarioForm scenario={scenario} onChange={setScenario} />
      <StrategyPanel scenario={scenario} onChange={setScenario} />
      <LocationPanel scenario={scenario} onChange={setScenario} />
      <form
        className="actions"
        aria-label="Save version"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <input
          aria-label="Version note"
          placeholder="Note for this version (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button type="submit" disabled={!dirty || save.isPending}>
          {save.isPending ? "Saving…" : "Save version"}
        </button>
        {(dirty || draftSavedAt) && (
          <button
            type="button"
            className="secondary"
            onClick={() => (draftSavedAt ? discard.mutate() : setScenario(version.scenario))}
          >
            Discard changes
          </button>
        )}
      </form>
      <p className="muted" role="status">
        {status}
      </p>
      {(save.error ?? draft.error ?? discard.error) && (
        <p role="alert" className="error">
          {(save.error ?? draft.error ?? discard.error)?.message}
        </p>
      )}
      <div className="actions">
        <button type="button" onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? "Running…" : "Run projection"}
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
          <BalanceChart
            rows={result.rows}
            accounts={scenario.accounts}
            info={result.account_info}
            owners={{
              taxpayer: scenario.taxpayer.name ?? "",
              spouse: scenario.spouse?.name ?? "",
            }}
            real={real}
          />
          <CliffChart rows={result.rows} real={real} />
          <ConversionChart
            real={real}
            points={result.rows.map((r) => ({
              year: r.year,
              deflator: r.deflator,
              conversion: r.conversions,
            }))}
          />
          {cumulative.data && <SocialSecurityChart data={cumulative.data} real={real} />}
          <div className="actions">
            <label className="field">
              <span>Near-cliff warning margin ($ of MAGI below a threshold)</span>
              <input
                type="number"
                min={0}
                step={500}
                value={margin}
                onChange={(e) => setMargin(e.target.value)}
              />
            </label>
            <span className="muted" aria-live="polite" data-testid="near-cliff-count">
              {(() => {
                const years = result.rows.filter((r) =>
                  r.cliffs.headroom.some(
                    (h) => h.headroom !== null && Number(h.headroom) <= margin,
                  ),
                ).length;
                return `${years} year${years === 1 ? "" : "s"} within ${money(margin)} of a cliff`;
              })()}
              {result.summary.irmaa_missing_lookback_years.length > 0 &&
                `; IRMAA lookback MAGI missing for ${result.summary.irmaa_missing_lookback_years.join(", ")} (enter prior-year MAGI)`}
            </span>
          </div>
          <YearTable rows={result.rows} real={real} margin={margin} />
          <FeieResults
            result={result}
            names={{
              taxpayer: scenario.taxpayer.name ?? "",
              spouse: scenario.spouse?.name ?? "",
            }}
          />
          <InheritancePanel
            result={result}
            real={real}
            names={{
              taxpayer: scenario.taxpayer.name ?? "",
              spouse: scenario.spouse?.name ?? "",
            }}
          />
          <StrategyResults result={result} />
        </section>
      )}
      <ComparePanel scenario={scenario} />
      <TimelineComparePanel scenario={scenario} />
      <LeverPanel
        scenario={scenario}
        saved={dirty ? null : { planId: plan.id, version: version.number }}
      />
      <MonteCarloPanel
        scenario={scenario}
        onChange={setScenario}
        saved={dirty ? null : { planId: plan.id, version: version.number }}
      />
      <OptimizerPanel
        scenario={scenario}
        saved={dirty ? null : { planId: plan.id, version: version.number }}
        real={real}
        onApplied={async (n) => {
          await client.invalidateQueries({ queryKey: ["plan", plan.id] });
          await client.invalidateQueries({ queryKey: ["plans"] });
          onSaved(n);
        }}
      />
      <RecommendationsPanel
        scenario={scenario}
        onChange={setScenario}
        saved={dirty ? null : { planId: plan.id, version: version.number }}
        onApplied={async (n) => {
          await client.invalidateQueries({ queryKey: ["plan", plan.id] });
          await client.invalidateQueries({ queryKey: ["plans"] });
          onSaved(n);
        }}
      />
    </div>
  );
}

export default function ProjectionPage({ planId }: { planId: number }) {
  const client = useQueryClient();
  const [opened, setOpened] = useState<number | null>(null);
  const [epoch, setEpoch] = useState(0);
  const plan = useQuery({ queryKey: ["plan", planId], queryFn: () => getPlan(planId) });
  const number = opened ?? plan.data?.latest_version ?? null;
  const version = useQuery({
    queryKey: ["version", planId, number],
    queryFn: () => getVersion(planId, number!),
    enabled: number !== null,
    staleTime: Infinity, // versions are immutable
  });
  const restore = useMutation({
    mutationFn: (n: number) => restoreVersion(planId, n),
    onSuccess: async (v) => {
      await client.invalidateQueries({ queryKey: ["plan", planId] });
      setOpened(v.number);
    },
  });

  if (plan.isPending) return <p>Loading the plan…</p>;
  if (plan.error) return <p role="alert">Could not load the plan: {plan.error.message}</p>;
  const p = plan.data;
  if (number === null) return <p role="alert">This plan has no saved versions.</p>;
  if (version.isPending) return <p>Loading version {number}…</p>;
  if (version.error) return <p role="alert">Could not load version: {version.error.message}</p>;

  // The server-side draft belongs to the version it was based on.
  const draft = p.draft && p.draft.base_version === number ? p.draft : null;
  return (
    <div className="plan">
      <div className="plan-head">
        <h2 className="page-title">{p.name}</h2>
        <a className="button secondary" href={planExportUrl(p.id)} download>
          Export plan
        </a>
      </div>
      <Editor
        key={`${number}:${epoch}`}
        plan={p}
        version={version.data}
        initial={draft ? draft.scenario : version.data.scenario}
        draftAt={draft?.updated_at ?? null}
        onSaved={(n) => {
          setOpened(n);
          setEpoch((e) => e + 1);
        }}
        onDiscarded={() => setEpoch((e) => e + 1)}
      />
      {restore.error && (
        <p role="alert" className="error">
          {restore.error.message}
        </p>
      )}
      <VersionHistory
        planId={p.id}
        versions={p.versions}
        current={number}
        onOpen={(n) => {
          setOpened(n);
          setEpoch((e) => e + 1);
        }}
        onRestore={(n) => restore.mutate(n)}
      />
    </div>
  );
}
