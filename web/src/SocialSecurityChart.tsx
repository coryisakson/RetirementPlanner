import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { CumulativeBenefits, CumulativeSeries } from "./api";
import { SERIES_COLORS } from "./BalanceChart";
import { money } from "./format";

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

// Three reference ages keep fixed hues; the plan's own age is drawn thick; the other ages are
// neutral thin lines so nine series never cycle colors.
const AGE_COLORS: Record<number, string> = {
  62: SERIES_COLORS[1],
  67: SERIES_COLORS[0],
  70: SERIES_COLORS[2],
};
const OTHER_INK = "#c3c2b7";

function PersonChart({ series, real }: { series: CumulativeSeries[]; real: boolean }) {
  const years = series[0].years;
  const data = years.map((year, i) => {
    const point: Record<string, number> = { year };
    for (const s of series)
      point[`age${s.claim_age}`] = Number(real ? s.cumulative_real[i] : s.cumulative[i]);
    return point;
  });
  const names = Object.fromEntries(
    series.map((s) => [
      `age${s.claim_age}`,
      `Claim at ${s.claim_age}${s.current ? " (plan)" : ""}`,
    ]),
  );
  const who = series[0].name;
  return (
    <figure className="chart" aria-label={`Cumulative Social Security for ${who} by claim age`}>
      <figcaption>
        {who}: Social Security received to date by claim age (
        {real ? "start-year dollars" : "nominal dollars"}).{" "}
        {series
          .filter((s) => s.breakeven_vs_62 !== null && [67, 70].includes(s.claim_age))
          .map((s) => `Claiming at ${s.claim_age} passes 62 in ${s.breakeven_vs_62}.`)
          .join(" ")}
      </figcaption>
      <ResponsiveContainer width="100%" height={280}>
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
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
          <Legend formatter={(key: string) => names[key] ?? key} />
          {series.map((s) => (
            <Line
              key={s.claim_age}
              type="monotone"
              dataKey={`age${s.claim_age}`}
              name={`age${s.claim_age}`}
              stroke={AGE_COLORS[s.claim_age] ?? (s.current ? SERIES_COLORS[3] : OTHER_INK)}
              strokeWidth={s.current ? 3 : AGE_COLORS[s.claim_age] ? 2 : 1}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </figure>
  );
}

export default function SocialSecurityChart({
  data,
  real,
}: {
  data: CumulativeBenefits;
  real: boolean;
}) {
  const owners = [...new Set(data.series.map((s) => s.owner))];
  if (owners.length === 0) return null;
  return (
    <section aria-label="Social Security cumulative benefits">
      <h3>Social Security received by claim age</h3>
      {owners.map((o) => (
        <PersonChart key={o} series={data.series.filter((s) => s.owner === o)} real={real} />
      ))}
      <p className="muted small">{data.note}</p>
    </section>
  );
}
