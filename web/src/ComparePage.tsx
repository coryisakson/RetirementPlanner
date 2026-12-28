import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  compareStrategies,
  compareVersions,
  DEFAULT_WEIGHTS,
  exportComparison,
  getPlan,
  getVersion,
  listPlans,
  saveVersion,
  type AcaMetrics,
  type CompareItem,
  type ComparisonWeights,
  type MetricRow,
  type Scenario,
  type StrategyPreset,
  type VersionComparison,
} from "./api";
import { money } from "./format";
import NumberInput from "./NumberInput";
import { SAME_STRATEGY_REASON, stableText } from "./sameStrategy";
import { cell, colHead, row, rowgroup, rowHead, stackTable } from "./stackTable";
import { strategyOf } from "./StrategyPanel";

const WEIGHT_LABELS: [keyof ComparisonWeights, string][] = [
  ["tax", "Lifetime federal tax"],
  ["cliff_costs", "Income-cliff effect"],
  ["after_tax_value", "After-tax value (today's $)"],
  ["ending_net_worth", "Ending net worth (today's $)"],
  ["shortfall_years", "Shortfall years"],
  ["net_to_heirs", "Left to heirs, after all tax (today's $)"],
];

function cellText(m: MetricRow, v: string | null): string {
  if (v === null) return "—";
  if (m.unit === "usd") return money(Number(v));
  if (m.unit === "share") return `${(Number(v) * 100).toFixed(0)}%`;
  return String(Number(v));
}

function VersionPicker({
  item,
  onChange,
  onRemove,
  index,
}: {
  item: CompareItem | null;
  onChange: (i: CompareItem | null) => void;
  onRemove: (() => void) | null;
  index: number;
}) {
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => listPlans() });
  const plan = useQuery({
    queryKey: ["plan", item?.plan_id],
    queryFn: () => getPlan(item!.plan_id),
    enabled: item !== null,
  });
  return (
    <div className="row">
      <label className="field">
        <span>Scenario {index + 1}: plan</span>
        <select
          value={item?.plan_id ?? ""}
          onChange={(e) => {
            const id = Number(e.target.value);
            const p = plans.data?.find((x) => x.id === id);
            onChange(p && p.latest_version ? { plan_id: id, version: p.latest_version } : null);
          }}
        >
          <option value="">Choose a plan</option>
          {plans.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Version</span>
        <select
          value={item?.version ?? ""}
          disabled={item === null}
          onChange={(e) => item && onChange({ ...item, version: Number(e.target.value) })}
        >
          {plan.data?.versions.map((v) => (
            <option key={v.number} value={v.number}>
              v{v.number}
              {v.label ? ` (${v.label})` : ""}
            </option>
          ))}
        </select>
      </label>
      {onRemove && (
        <button type="button" className="secondary" onClick={onRemove}>
          Remove
        </button>
      )}
    </div>
  );
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function ComparisonTable({ data }: { data: VersionComparison }) {
  const c = data.comparison;
  return (
    <div className="table-wrap">
      <table
        className="compare comparison stack-table"
        aria-label="Scenario comparison"
        {...stackTable}
      >
        <thead {...rowgroup}>
          <tr {...row}>
            <th {...colHead}>Metric</th>
            {c.columns.map((col) => (
              <th key={col} {...colHead}>
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody {...rowgroup}>
          {c.metrics.map((m) => (
            <tr key={m.key} {...row}>
              <th {...rowHead}>
                {m.label}
                {m.better && <span className="muted small"> ({m.better} is better)</span>}
              </th>
              {m.values.map((v, i) => {
                const win = m.winners.includes(i);
                return (
                  <td key={i} className={win ? "winner" : undefined} {...cell(c.columns[i]!)}>
                    {cellText(m, v)}
                    {win && <span className="visually-hidden"> (best)</span>}
                    {win && <span aria-hidden="true"> ★</span>}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr {...row}>
            <th {...rowHead}>Overall weighted score (lower is better)</th>
            {c.overall.map((v, i) => (
              <td
                key={i}
                className={i === c.overall_winner ? "winner" : undefined}
                {...cell(c.columns[i]!)}
              >
                {Number(v).toFixed(2)}
                {i === c.overall_winner && <span> ★ overall winner</span>}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Years in which a compared scenario claims FEIE: tax per column (nominal $). */
export function FeieYearsTable({ data }: { data: VersionComparison }) {
  const c = data.comparison;
  const years = c.feie_years ?? [];
  if (!years.length) return null;
  const v = (x: string | null) => (x === null ? "—" : money(Number(x)));
  return (
    <div className="table-wrap">
      <table className="compare stack-table" aria-label="Tax with vs without FEIE" {...stackTable}>
        <caption>Years abroad with FEIE claimed: US + local tax (federal − credit + local)</caption>
        <thead {...rowgroup}>
          <tr {...row}>
            <th {...colHead}>Year</th>
            {c.columns.map((col) => (
              <th key={col} {...colHead}>
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody {...rowgroup}>
          {years.map((y) => (
            <tr key={y.year} {...row}>
              <th {...rowHead}>{y.year}</th>
              {y.us_and_local_tax.map((t, i) => (
                <td key={i} {...cell(c.columns[i]!)}>
                  {v(t)}
                  <span className="muted small">
                    {" "}
                    (excluded {v(y.excluded[i])}, federal {v(y.federal_tax[i])}, credit{" "}
                    {v(y.foreign_tax_credit[i])}, local {v(y.local_tax[i])})
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Side-by-side comparison of saved plan versions with winners and user-set weights. */
const CURRENT = "current";

const yearList = (years: number[]) => (years.length === 0 ? "None" : years.join(", "));

/** The ACA rows of the cap comparison: label, the A/B cell text, and the B − A difference (money
 * rows only). Conversions are split into the working years and the retired years. */
const CAP_ROWS: [string, (a: AcaMetrics) => string, ((a: AcaMetrics) => number)?][] = [
  [
    "Premium tax credit received (lifetime)",
    (a) => money(Number(a.lifetime_aca_credit)),
    (a) => Number(a.lifetime_aca_credit),
  ],
  [
    "Credit lost to the subsidy cliff (lifetime)",
    (a) => money(Number(a.lifetime_aca_cliff_loss)),
    (a) => Number(a.lifetime_aca_cliff_loss),
  ],
  ["Years over the subsidy cliff", (a) => yearList(a.over_aca_cliff_years)],
  ["Years over your cap", (a) => yearList(a.over_aca_target_years)],
  ["Lifetime federal tax", (a) => money(Number(a.lifetime_tax)), (a) => Number(a.lifetime_tax)],
  ["Ending balance", (a) => money(Number(a.ending_balance)), (a) => Number(a.ending_balance)],
  [
    "Roth conversions, all years",
    (a) => money(Number(a.total_conversions)),
    (a) => Number(a.total_conversions),
  ],
  [
    "Roth conversions while working",
    (a) => money(Number(a.working_year_conversions)),
    (a) => Number(a.working_year_conversions),
  ],
  [
    "Roth conversions while retired",
    (a) => money(Number(a.retired_year_conversions)),
    (a) => Number(a.retired_year_conversions),
  ],
];

const signedMoney = (n: number) => `${n > 0 ? "+" : ""}${money(n)}`;

/** Two strategies, each the current one or a catalog preset, side by side on the ACA numbers.
 * A preset's law flags (CSR cost sharing) go to the endpoint for its own side only. */
export function CapStrategyCompare({
  scenario,
  presets,
}: {
  scenario: Scenario;
  presets: StrategyPreset[];
}) {
  const preset = (key: string) => presets.find((p) => p.key === key);
  const strategyFor = (key: string) => preset(key)?.strategy ?? strategyOf(scenario);
  const lawFor = (key: string) => {
    const flags = preset(key)?.law;
    return flags && Object.keys(flags).length > 0 ? { ...scenario.law, ...flags } : undefined;
  };
  /** What a side actually runs: its strategy and the law flags in force. */
  const effective = (key: string) =>
    stableText({ strategy: strategyFor(key), law: lawFor(key) ?? scenario.law });
  const [pickA, setPickA] = useState(CURRENT);
  // B starts on the first preset that is not the current strategy, so the first click compares
  // two different things.
  const [pickB, setPickB] = useState(
    () => presets.find((p) => effective(p.key) !== effective(CURRENT))?.key ?? CURRENT,
  );
  const sameSides = effective(pickA) === effective(pickB);
  const options: [string, string][] = [
    [CURRENT, "Current strategy"],
    ...presets.map((p): [string, string] => [p.key, p.label]),
  ];
  const label = (key: string) => options.find(([k]) => k === key)?.[1] ?? key;
  const cmp = useMutation({
    mutationFn: () =>
      compareStrategies(
        scenario,
        strategyFor(pickA),
        strategyFor(pickB),
        lawFor(pickA),
        lawFor(pickB),
      ),
  });
  const d = cmp.data;
  const picker = (name: string, value: string, set: (v: string) => void) => (
    <label className="field inline">
      <span>{name}</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        {options.map(([k, text]) => (
          <option key={k} value={k}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section aria-label="Compare ACA income limits" className="panel">
      <h3>Compare ACA income limits</h3>
      <p className="muted">
        Pick two strategies, the current one or a preset, and see what each costs and saves over the
        plan.
      </p>
      <div className="actions">
        {picker("Strategy A", pickA, setPickA)}
        {picker("Strategy B", pickB, setPickB)}
        <button
          type="button"
          onClick={() => cmp.mutate()}
          disabled={cmp.isPending || sameSides}
          aria-describedby={sameSides ? "cap-same" : undefined}
        >
          {cmp.isPending ? "Comparing…" : "Compare ACA income limits"}
        </button>
      </div>
      {sameSides && (
        <p id="cap-same" className="muted">
          {SAME_STRATEGY_REASON}
        </p>
      )}
      {cmp.error && (
        <p role="alert" className="error">
          {cmp.error.message}
        </p>
      )}
      {d && (
        <div className="table-wrap">
          <table
            className="compare stack-table"
            aria-label="ACA income limit comparison"
            {...stackTable}
          >
            <thead {...rowgroup}>
              <tr {...row}>
                <th {...colHead}>Metric</th>
                <th {...colHead}>A: {label(pickA)}</th>
                <th {...colHead}>B: {label(pickB)}</th>
                <th {...colHead}>B − A</th>
              </tr>
            </thead>
            <tbody {...rowgroup}>
              {CAP_ROWS.map(([name, text, num]) => (
                <tr key={name} {...row}>
                  <th {...rowHead}>{name}</th>
                  <td {...cell(`A: ${label(pickA)}`)}>{d.a.aca ? text(d.a.aca) : "—"}</td>
                  <td {...cell(`B: ${label(pickB)}`)}>{d.b.aca ? text(d.b.aca) : "—"}</td>
                  <td {...cell("B − A")}>
                    {num && d.a.aca && d.b.aca ? signedMoney(num(d.b.aca) - num(d.a.aca)) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function ComparePage() {
  const client = useQueryClient();
  const [items, setItems] = useState<(CompareItem | null)[]>([null, null]);
  const [weights, setWeights] = useState<ComparisonWeights | null>(null);
  const [withoutFeie, setWithoutFeie] = useState(false);
  const picked = items.filter((i): i is CompareItem => i !== null);
  // "Tax with vs without FEIE": each version is listed again with every FEIE box unchecked.
  const chosen = withoutFeie
    ? picked.flatMap((i) => [i, { ...i, without_feie: true }]).slice(0, 8)
    : picked;
  const first = picked[0];
  const firstVersion = useQuery({
    queryKey: ["version", first?.plan_id, first?.version],
    queryFn: () => getVersion(first!.plan_id, first!.version),
    enabled: first !== undefined,
    staleTime: Infinity,
  });
  const saved = firstVersion.data?.scenario.comparison ?? DEFAULT_WEIGHTS;
  const w = weights ?? saved;
  const compare = useMutation({ mutationFn: () => compareVersions(chosen, w) });
  const exporting = useMutation({
    mutationFn: async (format: "csv" | "json") =>
      download(await exportComparison(chosen, w, format), `comparison.${format}`),
  });
  const saveWeights = useMutation({
    mutationFn: () =>
      saveVersion(
        first!.plan_id,
        { ...firstVersion.data!.scenario, comparison: w },
        "Comparison weights changed",
      ),
    onSuccess: async (v) => {
      await client.invalidateQueries({ queryKey: ["plan", v.plan_id] });
      await client.invalidateQueries({ queryKey: ["plans"] });
      setItems(items.map((i, n) => (n === 0 && i ? { ...i, version: v.number } : i)));
    },
  });
  const changed = weights !== null && JSON.stringify(weights) !== JSON.stringify(saved);
  return (
    <section className="comparison" aria-label="Compare plans and versions">
      <p className="help">
        Pick saved versions (any plans) to compare side by side. The best value of each metric is
        marked ★; the overall winner uses the weights below, saved with the first scenario&apos;s
        plan.
      </p>
      {items.map((it, i) => (
        <VersionPicker
          key={i}
          index={i}
          item={it}
          onChange={(next) => setItems(items.map((x, n) => (n === i ? next : x)))}
          onRemove={items.length > 2 ? () => setItems(items.filter((_, n) => n !== i)) : null}
        />
      ))}
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={items.length >= 8}
          onClick={() => setItems([...items, null])}
        >
          Add a scenario
        </button>
        <label className="check">
          <input
            type="checkbox"
            checked={withoutFeie}
            onChange={(e) => setWithoutFeie(e.target.checked)}
          />
          Tax with vs without FEIE (adds each scenario re-run with every Form 2555 box unchecked)
        </label>
      </div>
      <fieldset aria-label="Score weights">
        <legend>Score weights (0 leaves a metric out)</legend>
        <div className="row">
          {WEIGHT_LABELS.map(([k, label]) => (
            <label key={k} className="field">
              <span>{label}</span>
              <NumberInput
                min={0}
                max={10}
                step={0.5}
                value={w[k]}
                onValue={(_, text) => setWeights({ ...w, [k]: text })}
              />
            </label>
          ))}
        </div>
        <button
          type="button"
          className="secondary"
          disabled={!changed || !firstVersion.data || saveWeights.isPending}
          onClick={() => saveWeights.mutate()}
        >
          Save weights with the first scenario (new version)
        </button>
      </fieldset>
      <div className="actions">
        <button
          type="button"
          disabled={chosen.length < 2 || compare.isPending}
          onClick={() => compare.mutate()}
        >
          {compare.isPending ? "Comparing…" : "Compare"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={chosen.length < 2}
          onClick={() => exporting.mutate("csv")}
        >
          Export CSV
        </button>
        <button
          type="button"
          className="secondary"
          disabled={chosen.length < 2}
          onClick={() => exporting.mutate("json")}
        >
          Export JSON
        </button>
      </div>
      {(compare.error ?? exporting.error ?? saveWeights.error) && (
        <p role="alert" className="error">
          {(compare.error ?? exporting.error ?? saveWeights.error)?.message}
        </p>
      )}
      {compare.data && (
        <>
          <p data-testid="comparison-reason">{compare.data.comparison.reason}</p>
          <ComparisonTable data={compare.data} />
          <FeieYearsTable data={compare.data} />
          <p className="muted small">{compare.data.comparison.method}</p>
        </>
      )}
    </section>
  );
}
