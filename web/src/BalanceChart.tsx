import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AccountInfo, AccountPlan, YearRow } from "./api";
import { money } from "./format";
import { KIND_LABELS } from "./labels";
import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";
import { display } from "./YearTable";

// Reference categorical palette (dataviz skill), assigned in fixed order by account position so
// an account keeps its color as long as it stays in the list.
export const SERIES_COLORS = [
  "#2a78d6",
  "#eb6834",
  "#1baf7a",
  "#eda100",
  "#e87ba4",
  "#008300",
  "#6250d6",
  "#e34948",
];

const OTHER = "__other__";

export { KIND_LABELS };
const KIND_ORDER = Object.keys(KIND_LABELS);

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

export type Grouping = "account" | "type";

export interface Series {
  key: string;
  label: string;
  color: string;
  members: string[]; // account ids summed into this series
}

/** "Alex 401(k) - Current employer": the owner's name (unless the account name already starts
 * with it), the account name (or its kind), and the employer for a workplace plan. */
export function accountLabel(
  id: string,
  info: AccountInfo | undefined,
  plan: AccountPlan | undefined,
  owners: Record<string, string>,
): string {
  if (id === "ss-reinvest" && info?.name) return info.name; // the household's, not a person's
  const kind = info?.kind ?? plan?.account.kind ?? "";
  const owner = info?.owner ?? plan?.account.owner ?? "taxpayer";
  // A person without a name is "You" / "Your spouse" (personNames): "Your 401k".
  const name = owners[owner] || (owner === "spouse" ? "Your spouse" : "You");
  const who = name === "You" ? "Your" : name === "Your spouse" ? "Your spouse's" : name;
  const base = info?.name || plan?.account.name || KIND_LABELS[kind] || id;
  const employer = info?.employer || (plan?.account.employer as string | undefined) || "";
  const named = base.toLowerCase().startsWith(who.toLowerCase()) ? base : `${who} ${base}`;
  return employer ? `${named} - ${employer}` : named;
}

/** Entered account names by id, as the Projection tab shows them: the scenario's accounts
 * (stored wrapped as {account}, or flat in a UI draft), then any in the result's account_info. */
export function accountNameMap(
  entries: unknown[],
  info: Record<string, AccountInfo>,
  owners: Record<string, string>,
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const entry of entries) {
    const plan = ((entry as { account?: AccountPlan["account"] }).account ??
      entry) as AccountPlan["account"];
    names[plan.id] = accountLabel(plan.id, info[plan.id], { account: plan } as AccountPlan, owners);
  }
  for (const [id, i] of Object.entries(info)) {
    if (!(id in names)) names[id] = accountLabel(id, i, undefined, owners);
  }
  return names;
}

/** The chart's series, in a fixed order with fixed colors. Never cycle hues: past eight series,
 * the rest fold into "Other accounts". */
export function seriesFor(
  ids: string[],
  grouping: Grouping,
  info: Record<string, AccountInfo>,
  plans: AccountPlan[],
  owners: Record<string, string>,
): Series[] {
  const byId = Object.fromEntries(plans.map((p) => [p.account.id, p]));
  let groups: { key: string; label: string; members: string[] }[];
  if (grouping === "type") {
    const kinds = new Map<string, string[]>();
    for (const id of ids) {
      const kind = info[id]?.kind ?? byId[id]?.account.kind ?? "other";
      kinds.set(kind, [...(kinds.get(kind) ?? []), id]);
    }
    groups = [...kinds.entries()]
      .sort(([a], [b]) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b))
      .map(([kind, members]) => ({
        key: `kind:${kind}`,
        label: KIND_LABELS[kind] ?? kind,
        members,
      }));
  } else {
    groups = ids.map((id) => ({
      key: id,
      label: accountLabel(id, info[id], byId[id], owners),
      members: [id],
    }));
  }
  if (groups.length > SERIES_COLORS.length) {
    const keep = groups.slice(0, SERIES_COLORS.length - 1);
    const rest = groups.slice(SERIES_COLORS.length - 1);
    groups = [
      ...keep,
      { key: OTHER, label: "Other accounts", members: rest.flatMap((g) => g.members) },
    ];
  }
  return groups.map((g, i) => ({ ...g, color: SERIES_COLORS[i] }));
}

export interface TooltipRow {
  label: string;
  amount: string;
  total: string;
}

/** One row per series in `labels` (key -> display label) for a chart point, amounts formatted
 * with `money()`. Every row carries the same formatted total of the series values. */
export function tooltipRows(
  point: Record<string, number>,
  labels: Record<string, string>,
): TooltipRow[] {
  const keys = Object.keys(labels);
  const total = money(keys.reduce((sum, k) => sum + (point[k] ?? 0), 0));
  return keys.map((k) => ({ label: labels[k], amount: money(point[k] ?? 0), total }));
}

/** Hover card: the year, one swatch + label + amount row per series, and a bold Total. */
export function BalanceTooltipContent({
  point,
  labels,
  colors,
}: {
  point: Record<string, number> | undefined;
  labels: Record<string, string>;
  colors: Record<string, string>;
}) {
  if (!point) return null;
  const rows = tooltipRows(point, labels);
  const keys = Object.keys(labels);
  return (
    <div
      className="chart-tooltip"
      style={{
        background: "#fcfcfb",
        border: "1px solid #c3c2b7",
        padding: "8px 10px",
        fontSize: 13,
        maxWidth: 320,
        whiteSpace: "normal",
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4 }}>Year {point.year}</div>
      {rows.map((r, i) => (
        <div key={keys[i]} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <span>
            <span className="swatch" style={{ background: colors[keys[i]] }} aria-hidden="true" />{" "}
            {r.label}
          </span>
          <span>{r.amount}</span>
        </div>
      ))}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
          fontWeight: 700,
          borderTop: "1px solid #c3c2b7",
          marginTop: 4,
          paddingTop: 4,
        }}
      >
        <span>Total</span>
        <span>{rows[0]?.total ?? money(0)}</span>
      </div>
    </div>
  );
}

export default function BalanceChart({
  rows,
  accounts,
  info,
  owners,
  real,
  height = 340,
}: {
  rows: YearRow[];
  accounts: AccountPlan[];
  info: Record<string, AccountInfo>;
  owners: Record<string, string>;
  real: boolean;
  /** Plot height in px (the Overview uses a compact one). */
  height?: number;
}) {
  const [grouping, setGrouping] = useState<Grouping>("account");
  // A phone has no room beside the plot for names; the legend above carries them.
  const phone = useMediaQuery(PHONE_QUERY);
  // Series come from the run's own rows (the form may have changed since).
  const ids = rows.length ? Object.keys(rows[0].end_balances) : [];
  const series = seriesFor(ids, grouping, info, accounts, owners);
  const data = rows.map((r) => {
    const point: Record<string, number> = { year: r.year };
    for (const s of series)
      point[s.key] = s.members.reduce(
        (sum, id) => sum + display(r, r.end_balances[id] ?? "0", real),
        0,
      );
    return point;
  });
  const last = data[data.length - 1];
  // The legend's values: the hovered year, else the first year. The last year of a plan that
  // runs out is $0 for every account, which says nothing about the accounts.
  const [hover, setHover] = useState<number | null>(null);
  const shown = data[hover ?? 0];
  // Round years on every width (the axis picks its own otherwise, and drops some on a phone):
  // every 5 years, every 10 on a phone where five-year labels would collide.
  const step = phone ? 10 : 5;
  const ticks = data.map((d) => d.year).filter((y) => y % step === 0);
  const lastTotal = last ? series.reduce((s, x) => s + (last[x.key] ?? 0), 0) : 0;
  const labels = Object.fromEntries(series.map((s) => [s.key, s.label]));
  const colors = Object.fromEntries(series.map((s) => [s.key, s.color]));

  // Direct label at the right end of each band large enough to hold it (>= 5% of the total).
  const directLabel = (key: string, label: string, color: string) =>
    function DirectLabel(props: { x?: number | string; y?: number | string; index?: number }) {
      const { x, y, index } = props;
      if (index !== data.length - 1 || x === undefined || y === undefined) return null;
      if (!lastTotal || (last[key] ?? 0) / lastTotal < 0.05) return null;
      return (
        <text x={Number(x) + 6} y={Number(y) + 14} fill={color} fontSize={12} fontWeight={600}>
          {label}
        </text>
      );
    };

  return (
    <figure className="chart" aria-label={`End-of-year balances by ${grouping}`}>
      <figcaption>
        End-of-year balances by {grouping === "account" ? "account" : "account type"} (
        {real ? "start-year dollars" : "nominal dollars"}), stacked
      </figcaption>
      <fieldset className="toggle">
        <legend className="visually-hidden">Group balances</legend>
        <label>
          <input
            type="radio"
            name="grouping"
            checked={grouping === "account"}
            onChange={() => setGrouping("account")}
          />
          By account
        </label>
        <label>
          <input
            type="radio"
            name="grouping"
            checked={grouping === "type"}
            onChange={() => setGrouping("type")}
          />
          By type
        </label>
      </fieldset>
      {shown && (
        <p className="legend-year muted small" data-testid="legend-year">
          End of {shown.year}
          {hover == null ? " (point at the chart for another year)" : ""}:
        </p>
      )}
      <ul className="legend" aria-label="Chart legend">
        {series.map((s) => (
          <li key={s.key}>
            <span className="swatch" style={{ background: s.color }} aria-hidden="true" />
            {s.label}
            {shown && <span className="muted"> {money(shown[s.key] ?? 0)}</span>}
          </li>
        ))}
      </ul>
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart
          data={data}
          margin={{ top: 8, right: phone ? 8 : 200, bottom: 0, left: phone ? 0 : 8 }}
          onMouseMove={(state) => {
            const i = Number(state?.activeTooltipIndex);
            setHover(Number.isInteger(i) && i >= 0 && i < data.length ? i : null);
          }}
          onMouseLeave={() => setHover(null)}
        >
          <CartesianGrid stroke="#e6e6e3" vertical={false} />
          <XAxis
            dataKey="year"
            ticks={ticks.length >= 2 ? ticks : undefined}
            interval={ticks.length >= 2 ? 0 : "preserveEnd"}
            tick={{ fill: "#52514e", fontSize: 12 }}
            stroke="#c3c2b7"
          />
          <YAxis
            tickFormatter={(v: number) => compact.format(v)}
            tick={{ fill: "#52514e", fontSize: 12 }}
            stroke="#c3c2b7"
            width={phone ? 48 : 72}
          />
          <Tooltip
            allowEscapeViewBox={{ x: false, y: false }}
            wrapperStyle={{ zIndex: 10, maxWidth: 320 }}
            content={({ payload }) => (
              <BalanceTooltipContent
                point={payload?.[0]?.payload as Record<string, number> | undefined}
                labels={labels}
                colors={colors}
              />
            )}
          />
          {series.map((s) => (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.key}
              stackId="balances"
              stroke="#fcfcfb"
              strokeWidth={2}
              fill={s.color}
              fillOpacity={0.9}
              isAnimationActive={false}
              label={phone ? undefined : directLabel(s.key, s.label, s.color)}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </figure>
  );
}
