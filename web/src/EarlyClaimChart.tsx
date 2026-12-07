import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { EarlyClaimComparison } from "./api";
import { SERIES_COLORS } from "./BalanceChart";
import { money } from "./format";

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Total portfolio by the primary person's age: claim at 62 and reinvest vs spend directly. */
export default function EarlyClaimChart({
  data,
  real,
}: {
  data: EarlyClaimComparison;
  real: boolean;
}) {
  const points = data.years.map((y) => ({
    age: y.age,
    early: Number(real ? y.early_real : y.early),
    baseline: Number(real ? y.baseline_real : y.baseline),
    reinvested: Number((real ? y.early_reinvested_real : y.early_reinvested) ?? 0),
  }));
  const names: Record<string, string> = {
    early: data.early.label,
    baseline: data.baseline.label,
    reinvested: "of which reinvested Social Security",
  };
  return (
    <figure className="chart" aria-label="Total portfolio: claim at 62 and reinvest vs baseline">
      <figcaption>
        Total portfolio at year end by your age ({real ? "start-year dollars" : "nominal dollars"}).
        {data.breakeven_age != null && ` Breakeven at age ${data.breakeven_age} (marked).`}
      </figcaption>
      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={points} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="#e6e6e3" vertical={false} />
          <XAxis dataKey="age" tick={{ fill: "#52514e", fontSize: 12 }} stroke="#c3c2b7" />
          <YAxis
            tickFormatter={(v: number) => compact.format(v)}
            tick={{ fill: "#52514e", fontSize: 12 }}
            stroke="#c3c2b7"
            width={72}
          />
          <Tooltip
            formatter={(value, name) => [money(Number(value)), names[String(name)] ?? name]}
            labelFormatter={(label) => `Age ${label}`}
          />
          <Legend formatter={(key: string) => names[key] ?? key} />
          <Line
            type="monotone"
            dataKey="early"
            name="early"
            stroke={SERIES_COLORS[0]}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="baseline"
            name="baseline"
            stroke={SERIES_COLORS[1]}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="reinvested"
            name="reinvested"
            stroke={SERIES_COLORS[0]}
            strokeWidth={2}
            strokeDasharray="6 4"
            dot={false}
            isAnimationActive={false}
          />
          {data.breakeven_age != null && (
            <ReferenceLine
              x={data.breakeven_age}
              stroke="#52514e"
              strokeDasharray="4 3"
              label={{ value: "Breakeven", fill: "#52514e", fontSize: 12, position: "top" }}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </figure>
  );
}
