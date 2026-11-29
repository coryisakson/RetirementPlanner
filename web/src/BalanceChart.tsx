import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AccountPlan, YearRow } from "./api";
import { money } from "./format";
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

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

export default function BalanceChart({
  rows,
  accounts,
  real,
}: {
  rows: YearRow[];
  accounts: AccountPlan[];
  real: boolean;
}) {
  // Never cycle hues: past eight accounts, the rest fold into "Other".
  // Series come from the run's own rows (the form may have changed since); names from the form.
  const all = rows.length ? Object.keys(rows[0].end_balances) : [];
  const folded = all.length > SERIES_COLORS.length ? all.slice(SERIES_COLORS.length - 1) : [];
  const ids = folded.length ? [...all.slice(0, SERIES_COLORS.length - 1), OTHER] : all;
  const names: Record<string, string> = {
    ...Object.fromEntries(accounts.map((a) => [a.account.id, a.account.name || a.account.id])),
    [OTHER]: "Other accounts",
  };
  const data = rows.map((r) => {
    const value = (id: string) => display(r, r.end_balances[id] ?? "0", real);
    const point: Record<string, number> = { year: r.year };
    for (const id of ids)
      point[id] = id === OTHER ? folded.reduce((s, f) => s + value(f), 0) : value(id);
    return point;
  });
  return (
    <figure className="chart" aria-label="End-of-year balances by account">
      <figcaption>
        End-of-year balances by account ({real ? "start-year dollars" : "nominal dollars"}), stacked
      </figcaption>
      <ResponsiveContainer width="100%" height={320}>
        <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="#e6e6e3" vertical={false} />
          <XAxis dataKey="year" tick={{ fill: "#52514e", fontSize: 12 }} stroke="#c3c2b7" />
          <YAxis
            tickFormatter={(v: number) => compact.format(v)}
            tick={{ fill: "#52514e", fontSize: 12 }}
            stroke="#c3c2b7"
            width={72}
          />
          <Tooltip
            formatter={(value, name) => [money(Number(value)), names[String(name)] ?? name]}
            labelFormatter={(label) => `Year ${label}`}
          />
          <Legend formatter={(id: string) => names[id] ?? id} />
          {ids.map((id, i) => (
            <Area
              key={id}
              type="monotone"
              dataKey={id}
              name={id}
              stackId="balances"
              stroke="#fcfcfb"
              strokeWidth={2}
              fill={SERIES_COLORS[i]}
              fillOpacity={0.9}
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </figure>
  );
}
