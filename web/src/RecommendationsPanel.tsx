import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  applyRecommendation,
  diffRecommendation,
  fetchRecommendationPresets,
  getRecommendation,
  listRecommendations,
  startRecommendation,
  stopRecommendation,
  type LocationRecommendation,
  type RecDecision,
  type RecMetrics,
  type RecommendationRun,
  type RecommendationSettings,
  type RecommendationWeights,
  type Scenario,
  type WeightKey,
} from "./api";
import Explainer from "./Explainer";
import { WithHelp } from "./FormFields";
import { fromPercent, money, percent, toPercent, when } from "./format";
import HelpTip from "./HelpTip";
import NumberInput, { BlockedNote, useNumberBlocked } from "./NumberInput";
import { POLL_MS } from "./OptimizerPanel";
import PageAnswer from "./PageAnswer";

export const REC_DISCLAIMER = "Planning estimates, not personalised financial advice.";

export const PRESET_LABELS: Record<string, string> = {
  balanced: "Balanced",
  max_spending: "Max spending",
  safety_first: "Safety first",
  heirs: "Leave most to heirs",
};

const WEIGHT_LABELS: [WeightKey, string][] = [
  ["spending", "Lifetime after-tax spending"],
  ["success", "Success rate"],
  ["stability", "Spending stability"],
  ["heirs", "Value to heirs"],
  ["worst_case", "A bad-markets cushion"],
];

/** Help ids of the weights; the same entries explain the matching result columns. */
const WEIGHT_HELP: Record<WeightKey, string> = {
  spending: "rec.spending",
  success: "rec.success",
  stability: "rec.stability",
  heirs: "rec.heirs",
  worst_case: "rec.worst_case",
};

export const DEFAULT_SETTINGS: RecommendationSettings = {
  weights: { spending: "1", success: "1", stability: "1", heirs: "1", worst_case: "1" },
  preset: "balanced",
  min_success_rate: null,
  paths: 100,
};

function metricText(key: WeightKey, m: RecMetrics): string {
  if (key === "success") return percent(m.success);
  if (key === "stability") return percent(m.stability);
  return money(Number(m[key]));
}

/** The steps a weight takes, in words (UX P-S7: no free numbers). They cover every preset. */
export const WEIGHT_STEPS: [number, string][] = [
  [0, "Ignore"],
  [0.5, "A little"],
  [1, "Some"],
  [2, "More"],
  [3, "A lot"],
];

/** A weight in words; a value off the steps (an older plan, or set by the assistant) as itself. */
export function weightWord(w: string): string {
  const n = Number(w);
  return WEIGHT_STEPS.find(([s]) => s === n)?.[1] ?? `Custom (${n})`;
}

/** One weight as a stepper: less and more move to the next step down or up. */
function WeightStepper({
  label,
  value,
  lastOne,
  onChange,
}: {
  label: string;
  value: string;
  /** The only weight above 0: it cannot go to 0 (the search needs one). */
  lastOne: boolean;
  onChange: (text: string) => void;
}) {
  const n = Number(value);
  const down = WEIGHT_STEPS.filter(([s]) => s < n).pop()?.[0];
  const up = WEIGHT_STEPS.find(([s]) => s > n)?.[0];
  const blockedDown = down === undefined || (down === 0 && lastOne);
  return (
    <div className="field weight-stepper" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="stepper">
        <button
          type="button"
          className="secondary"
          aria-label={`Less: ${label}`}
          title={down === 0 && lastOne ? "At least one thing has to matter" : undefined}
          disabled={blockedDown}
          onClick={() => onChange(String(down))}
        >
          −
        </button>
        <output aria-live="polite">{weightWord(value)}</output>
        <button
          type="button"
          className="secondary"
          aria-label={`More: ${label}`}
          disabled={up === undefined}
          onClick={() => onChange(String(up))}
        >
          +
        </button>
      </div>
    </div>
  );
}

/** Weights (with presets) and the success-rate floor, folded behind the preset's name, then the
 * path count under Advanced; all saved with the plan. */
function WeightsEditor({
  value,
  presets,
  onChange,
}: {
  value: RecommendationSettings;
  presets: Record<string, RecommendationWeights>;
  onChange: (s: RecommendationSettings) => void;
}) {
  const presetName = value.preset ? (PRESET_LABELS[value.preset] ?? value.preset) : "Custom";
  const above = WEIGHT_LABELS.filter(([k]) => Number(value.weights[k]) > 0).length;
  return (
    <>
      <details className="fold" data-testid="weights-fold">
        <summary>What matters most to you: {presetName} (change)</summary>
        <fieldset aria-label="Recommendation weights">
          <div className="row">
            <WithHelp help="rec.preset" label="Preset">
              <label className="field">
                <span>Preset</span>
                <select
                  value={value.preset ?? ""}
                  onChange={(e) => {
                    const p = e.target.value;
                    if (p && presets[p])
                      onChange({ ...value, preset: p, weights: { ...presets[p] } });
                  }}
                >
                  <option value="">Custom</option>
                  {Object.keys(presets).map((k) => (
                    <option key={k} value={k}>
                      {PRESET_LABELS[k] ?? k}
                    </option>
                  ))}
                </select>
              </label>
            </WithHelp>
          </div>
          <div className="row">
            {WEIGHT_LABELS.map(([k, label]) => (
              <WithHelp key={k} help={WEIGHT_HELP[k]} label={label}>
                <WeightStepper
                  label={label}
                  value={value.weights[k]}
                  lastOne={above === 1 && Number(value.weights[k]) > 0}
                  onChange={(text) =>
                    onChange({
                      ...value,
                      preset: null,
                      weights: { ...value.weights, [k]: text },
                    })
                  }
                />
              </WithHelp>
            ))}
          </div>
          <div className="row">
            <WithHelp help="rec.min_success" label="Success-rate floor (%; blank: none)">
              <label className="field">
                <span>Success-rate floor (%; blank: none)</span>
                <NumberInput
                  nullable
                  min={0}
                  max={100}
                  step={1}
                  value={toPercent(value.min_success_rate ?? null)}
                  onValue={(n, text) =>
                    onChange({
                      ...value,
                      min_success_rate: n === null ? null : fromPercent(text),
                    })
                  }
                />
              </label>
            </WithHelp>
          </div>
        </fieldset>
      </details>
      <details className="fold" data-testid="recommend-advanced">
        <summary>Advanced</summary>
        <WithHelp help="rec.paths" label="Market paths per option (more = slower)">
          <label className="field">
            <span>Market paths per option (more = slower)</span>
            <NumberInput
              min={1}
              max={2000}
              step={10}
              value={value.paths ?? 100}
              onValue={(n) => onChange({ ...value, paths: n })}
            />
          </label>
        </WithHelp>
      </details>
    </>
  );
}

function DecisionCard({ d }: { d: RecDecision }) {
  return (
    <article className="card" aria-label={d.title}>
      <h4>
        {d.title}
        {d.close_call && <span className="badge"> Close call</span>}
        {d.status === "not_searched" && <span className="badge"> Not searched</span>}
      </h4>
      {d.status === "not_applicable" ? (
        <p className="muted">Not applicable: {d.not_applicable}</p>
      ) : (
        <>
          <p>
            <strong>{d.chosen_label}</strong>
            {d.changed ? (
              <span className="muted"> (as entered: {d.as_entered})</span>
            ) : (
              <span className="muted"> (keep as entered)</span>
            )}
          </p>
          {d.runner_up_label && (
            <p className="small">
              Runner-up: {d.runner_up_label}; score gap {d.score_gap}
              {d.relative_gap !== null && ` (${percent(d.relative_gap, 2)})`}
              <HelpTip id="rec.score_gap" label="Score gap" />
            </p>
          )}
          <p className="small">{d.reason}</p>
          <details>
            <summary>Show the math ({d.candidates.length} candidates ranked)</summary>
            <p className="small">Grid: {d.grid}</p>
            <div className="table-wrap">
              <table className="compare" aria-label={`Candidates: ${d.title}`}>
                <thead>
                  <tr>
                    <th>
                      #<HelpTip id="rec.rank" label="Rank" />
                    </th>
                    <th>Candidate</th>
                    <th>
                      Score
                      <HelpTip id="rec.score" label="Score" />
                    </th>
                    {WEIGHT_LABELS.map(([k, label]) => (
                      <th key={k}>
                        {label}
                        <HelpTip id={WEIGHT_HELP[k]} label={label} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {d.candidates.map((c) => (
                    <tr key={c.key}>
                      <td>{c.rank}</td>
                      <td>
                        {c.label}
                        {c.as_entered && " (as entered)"}
                        {!c.feasible && " (below the success floor)"}
                      </td>
                      <td>{c.score}</td>
                      {WEIGHT_LABELS.map(([k]) => (
                        <td key={k} title={`scaled ${c.normalised[k]} → ${c.contributions[k]}`}>
                          {metricText(k, c.metrics)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </article>
  );
}

function LocationCard({ loc }: { loc: LocationRecommendation }) {
  return (
    <section className="card" aria-label={`Retirement at ${loc.name}`}>
      <h3>
        {loc.name} ({loc.first_year}–{loc.last_year}, {loc.currency})
      </h3>
      {loc.notes.map((n) => (
        <p className="small" key={n}>
          {n}
        </p>
      ))}
      {loc.decisions.map((d) => (
        <DecisionCard key={d.key} d={d} />
      ))}
      {loc.spending_settings.length > 0 && (
        <>
          <h4>Spending settings in {loc.currency}</h4>
          <ul className="small">
            {loc.spending_settings.map((t) => (
              <li key={t.key}>
                {t.label}: {t.value !== null ? Number(t.value).toLocaleString("en-US") : "—"}{" "}
                {t.note}
              </li>
            ))}
          </ul>
        </>
      )}
      {loc.cliff_targets.length > 0 && (
        <>
          <h4>Cliff targets</h4>
          <ul className="small">
            {loc.cliff_targets.map((c) => (
              <li key={c.key}>
                <strong>{c.label}</strong> ({c.years[0]}–{c.years[c.years.length - 1]}):{" "}
                {c.limit_note}
                {c.min_headroom !== null && `; smallest headroom ${money(Number(c.min_headroom))}`}
                {c.over_years.length > 0 && `; over in ${c.over_years.join(", ")}`}
                {c.amount !== null && `; ${money(Number(c.amount))} over these years`}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function RunResult({ run, onApplied }: { run: RecommendationRun; onApplied: (n: number) => void }) {
  const client = useQueryClient();
  const r = run.result!;
  const apply = useMutation({
    mutationFn: () => applyRecommendation(run.id),
    onSuccess: async (v) => {
      await client.invalidateQueries({ queryKey: ["recommendations", run.plan_id] });
      onApplied(v.number);
    },
  });
  const b = r.working.bridge;
  return (
    <section aria-label="Recommendations">
      <p className="help">
        <strong>{r.disclaimer}</strong>
      </p>
      <p className="small">
        Run {run.id} on version {run.version}: {r.evaluations} candidates × {r.snapshot.paths} paths
        (seed {r.snapshot.seed}, {r.snapshot.market_model}), score {r.reference_score} as entered →{" "}
        {r.recommended_score} recommended
        {r.runtime_seconds !== null && `, ${r.runtime_seconds} s`}.
      </p>
      {r.truncated && (
        <p role="alert" className="error">
          Search truncated: {r.truncated_reason}
        </p>
      )}
      {r.changes.length > 0 && (
        <ul className="small" aria-label="Recommended changes">
          {r.changes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      )}
      <div className="actions">
        {run.applied_version ? (
          <span className="muted">Applied as version {run.applied_version}.</span>
        ) : (
          <button type="button" onClick={() => apply.mutate()} disabled={apply.isPending}>
            {apply.isPending ? "Saving…" : "Apply as new version"}
          </button>
        )}
      </div>
      {apply.error && (
        <p role="alert" className="error">
          {apply.error.message}
        </p>
      )}
      <h3>While working (accumulation)</h3>
      {r.working.decisions.map((d) => (
        <DecisionCard key={d.key} d={d} />
      ))}
      <article className="card" aria-label="Early-retirement bridge">
        <h4>Brokerage needed for the bridge to 59½</h4>
        <p className="small">{b.explanation}</p>
        {b.needed && (
          <details>
            <summary>Show the math</summary>
            <ul className="small">
              {b.trace.map((t) => (
                <li key={t.key}>
                  {t.label}: {money(Number(t.value ?? 0))}
                </li>
              ))}
              <li>
                Need {money(Number(b.need_real))}, available {money(Number(b.available_real))}
                {Number(b.shortfall_real) > 0 && `, short ${money(Number(b.shortfall_real))}`}
              </li>
            </ul>
          </details>
        )}
      </article>
      <h3>While not working (decumulation), per location</h3>
      {r.retirement.map((loc) => (
        <LocationCard key={loc.location_id ?? "us"} loc={loc} />
      ))}
      <details>
        <summary>Method and algorithm</summary>
        <p className="small">{r.method}</p>
        <p className="small">{r.algorithm}</p>
        <p className="small">
          Score scale: {money(Number(r.scale))} lifetime spending; rules{" "}
          {r.snapshot.rules_years.join(", ")}; inputs {r.snapshot.scenario_hash.slice(0, 12)}; paths{" "}
          {r.snapshot.paths_hash.slice(0, 12)}.
        </p>
      </details>
    </section>
  );
}

function History({
  planId,
  open,
  onOpen,
}: {
  planId: number;
  open: number | null;
  onOpen: (id: number) => void;
}) {
  const runs = useQuery({
    queryKey: ["recommendations", planId],
    queryFn: () => listRecommendations(planId),
  });
  const [diffFor, setDiffFor] = useState<number | null>(null);
  const diff = useQuery({
    queryKey: ["recommendation-diff", diffFor],
    queryFn: () => diffRecommendation(diffFor!),
    enabled: diffFor !== null,
    retry: false,
  });
  if (!runs.data || runs.data.length === 0) return null;
  return (
    <details open>
      <summary>History ({runs.data.length} runs)</summary>
      <ul className="small" aria-label="Recommendation history">
        {runs.data.map((x) => (
          <li key={x.id}>
            Run {x.id} · version {x.version} · {when(x.created_at)} · {x.status}
            {x.score && ` · score ${x.score}`}
            {x.truncated && " · truncated"}
            {x.applied_version && ` · applied as v${x.applied_version}`} · weights{" "}
            {WEIGHT_LABELS.map(([k]) => x.weights[k]).join("/")}{" "}
            {x.status === "done" && x.id !== open && (
              <button type="button" className="link" onClick={() => onOpen(x.id)}>
                Open
              </button>
            )}{" "}
            {x.status === "done" && (
              <button type="button" className="link" onClick={() => setDiffFor(x.id)}>
                Diff vs previous
              </button>
            )}
          </li>
        ))}
      </ul>
      {diffFor !== null && diff.error && <p className="muted">{diff.error.message}</p>}
      {diff.data && (
        <div className="table-wrap">
          <p className="small">
            {diff.data.older} → {diff.data.newer}: {diff.data.summary}; score change{" "}
            {diff.data.score_change}
          </p>
          <table className="compare" aria-label="Recommendation diff">
            <thead>
              <tr>
                <th>Decision</th>
                <th>Before</th>
                <th>After</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              {diff.data.decisions
                .filter((c) => c.old !== null || c.new !== null)
                .map((c) => (
                  <tr key={c.key} className={c.changed ? "changed" : undefined}>
                    <td>{c.title}</td>
                    <td>{c.old ?? "—"}</td>
                    <td>{c.new ?? "—"}</td>
                    <td>
                      {c.old_score ?? "—"} → {c.new_score ?? "—"}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

/** Recommendations for a saved version: weights (saved with the plan), run with progress, the
 * working-years and per-location retirement recommendations with reason, runner-up, score gap
 * and the math, the history of earlier runs with a diff, and "apply as new version". */
/** "m:ss" since a server timestamp (no zone suffix means UTC). */
function elapsed(createdAt: string, now: number): string {
  const t = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(createdAt) ? createdAt : `${createdAt}Z`);
  const s = Math.max(0, Math.round((now - t) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function RecommendationsPanel({
  scenario,
  onChange,
  saved,
  onApplied,
  onRunning,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  saved: { planId: number; version: number } | null;
  onApplied: (n: number) => void;
  /** Reports a running search (spinner on the output tab). */
  onRunning?: (running: boolean) => void;
}) {
  const settings = scenario.recommendation ?? DEFAULT_SETTINGS;
  const presets = useQuery({
    queryKey: ["recommend-presets"],
    queryFn: fetchRecommendationPresets,
    staleTime: Infinity,
  });
  const client = useQueryClient();
  // The same list (and cache entry) as the History fold below.
  const stored = useQuery({
    queryKey: ["recommendations", saved?.planId],
    queryFn: () => listRecommendations(saved!.planId),
    enabled: saved !== null,
  });
  // Reloading the page: pick up this version's run that is still going.
  const going = stored.data?.find(
    (x) => x.version === saved?.version && (x.status === "queued" || x.status === "running"),
  );
  const [picked, setRunId] = useState<number | null>(null);
  const runId = picked ?? going?.id ?? null;
  const start = useMutation({
    mutationFn: () =>
      startRecommendation(saved!.planId, saved!.version, {
        weights: settings.weights,
        min_success_rate: settings.min_success_rate ?? null,
        paths: settings.paths ?? null,
      }),
    onSuccess: (r) => setRunId(r.id),
  });
  const run = useQuery({
    queryKey: ["recommendation", runId],
    queryFn: () => getRecommendation(runId!),
    enabled: runId !== null,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      if (s === "done" || s === "failed") {
        void client.invalidateQueries({ queryKey: ["recommendations", saved?.planId] });
        return false;
      }
      return POLL_MS;
    },
  });
  const r = run.data;
  const stop = useMutation({
    mutationFn: () => stopRecommendation(runId!),
    onSuccess: (x) => client.setQueryData(["recommendation", runId], x),
  });
  const blocked = useNumberBlocked();
  const running =
    start.isPending || (r !== undefined && (r.status === "queued" || r.status === "running"));
  useEffect(() => {
    onRunning?.(running);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report changes only
  }, [running]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const changes = r?.status === "done" ? r.result?.changes.length : undefined;
  const earlier = stored.data?.length ?? 0;
  const answer = running
    ? "Searching the candidates…"
    : r?.status === "failed"
      ? "The last run failed (see below)."
      : changes !== undefined
        ? changes === 0
          ? "Every setting as entered is already the best candidate."
          : `The best-ranked plan changes ${changes} setting${changes === 1 ? "" : "s"} from what you entered (listed below); you can apply it as a new version.`
        : earlier > 0
          ? `${earlier} earlier run${earlier === 1 ? " is" : "s are"} stored: open one from History below, or start a new run.`
          : `Not run yet: ranks whole candidate plans, for the working years and each place you retire, by what matters to you.`;
  return (
    <section className="panel" aria-label="Recommendations panel">
      <PageAnswer live>{answer}</PageAnswer>
      <p className="help">
        Two recommendations per scenario: one for the working years and one for each location in
        retirement. Every candidate runs the full projection on the same return paths (one seed),
        and is ranked by your weights. {REC_DISCLAIMER}
      </p>
      <Explainer id="recommendations" />
      {presets.data && (
        <WeightsEditor
          value={settings}
          presets={presets.data.presets}
          onChange={(s) => onChange({ ...scenario, recommendation: s })}
        />
      )}
      {saved === null ? (
        <p className="muted">
          Save the plan first: recommendations run on a saved version (and save the weights with
          it).
        </p>
      ) : (
        <div className="actions">
          <button type="button" onClick={() => start.mutate()} disabled={running || blocked}>
            {running ? "Searching…" : "Run recommendations"}
          </button>
          <BlockedNote what="Running" />
          {r && running && (
            <>
              <label className="field">
                <span>
                  Progress: {r.evaluations} of up to {r.max_evaluations} candidates · elapsed{" "}
                  {elapsed(r.created_at, now)}
                </span>
                <progress value={r.evaluations} max={r.max_evaluations} />
              </label>
              <button type="button" onClick={() => stop.mutate()} disabled={stop.isPending}>
                Stop and use what is found so far
              </button>
            </>
          )}
        </div>
      )}
      {running && (
        <p className="muted">
          A large plan can take many minutes. The search keeps running on the server if you leave
          this page; come back and it picks up where it is.
        </p>
      )}
      {(start.error ?? run.error) && (
        <p role="alert" className="error">
          {(start.error ?? run.error)?.message}
        </p>
      )}
      {r?.status === "failed" && (
        <p role="alert" className="error">
          Recommendation run failed: {r.error}
        </p>
      )}
      {r?.status === "done" && r.result && <RunResult run={r} onApplied={onApplied} />}
      {saved !== null && <History planId={saved.planId} open={runId} onOpen={setRunId} />}
    </section>
  );
}
