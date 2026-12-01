import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Band } from "./api";
import { SERIES_COLORS } from "./BalanceChart";
import { money } from "./format";

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

// One hue (magnitude, not identity): the 10-90 band lightest, 25-75 darker, the median a 2px line.
const HUE = SERIES_COLORS[0];

/** Percentile fan of a per-year quantity across paths, start-year dollars, with a table view. */
export default function FanChart({
  bands,
  title,
  label,
}: {
  bands: Band[];
  title: string;
  label: string;
}) {
  const data = bands.map((b) => ({
    year: b.year,
    outer: [Number(b.p10), Number(b.p90)],
    inner: [Number(b.p25), Number(b.p75)],
    median: Number(b.p50),
  }));
  return (
    <figure className="chart" aria-label={label}>
      <figcaption>{title}</figcaption>
      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="#e6e6e3" vertical={false} />
          <XAxis dataKey="year" tick={{ fill: "#52514e", fontSize: 12 }} stroke="#c3c2b7" />
          <YAxis
            tickFormatter={(v: number) => compact.format(v)}
            tick={{ fill: "#52514e", fontSize: 12 }}
            stroke="#c3c2b7"
            width={72}
          />
          <Tooltip
            formatter={(v: unknown) =>
              Array.isArray(v)
                ? `${money(Number(v[0]))} – ${money(Number(v[1]))}`
                : money(Number(v))
            }
          />
          <Legend />
          <Area
            dataKey="outer"
            name="10th–90th percentile"
            stroke="none"
            fill={HUE}
            fillOpacity={0.15}
            isAnimationActive={false}
          />
          <Area
            dataKey="inner"
            name="25th–75th percentile"
            stroke="none"
            fill={HUE}
            fillOpacity={0.3}
            isAnimationActive={false}
          />
          <Line
            dataKey="median"
            name="Median"
            stroke={HUE}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
      <details>
        <summary>Table view</summary>
        <div className="table-wrap">
          <table aria-label={`${label} table`}>
            <thead>
              <tr>
                <th>Year</th>
                <th>10th</th>
                <th>25th</th>
                <th>Median</th>
                <th>75th</th>
                <th>90th</th>
              </tr>
            </thead>
            <tbody>
              {bands.map((b) => (
                <tr key={b.year}>
                  <td>{b.year}</td>
                  {[b.p10, b.p25, b.p50, b.p75, b.p90].map((v, i) => (
                    <td key={i}>{money(Number(v))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
