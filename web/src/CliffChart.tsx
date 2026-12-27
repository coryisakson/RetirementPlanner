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
import type { YearRow } from "./api";
import { SERIES_COLORS } from "./BalanceChart";
import { money } from "./format";
import { thresholdLabel } from "./labels";
import { display } from "./YearTable";

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

// Data series take the first two categorical hues; threshold lines are neutral ink, dashed, so
// they read as reference lines rather than as more data. Bracket edges (taxable-income basis)
// are lighter than cliff lines (MAGI basis).
const BRACKET_INK = "#a3a29c";
const CLIFF_INK = "#52514e";

/** Show threshold lines that fall within this multiple of the highest income plotted. */
const RANGE = 1.25;

/** The chart's data points and the threshold lines worth drawing for these rows. A line with no
 * amount in a year leaves a gap; lines far above everything plotted are dropped (RANGE). */
export function cliffSeries(rows: YearRow[], real: boolean) {
  const labels = new Map<string, { label: string; basis: string }>();
  for (const r of rows)
    for (const t of r.thresholds)
      if (!labels.has(t.key)) labels.set(t.key, { label: t.label, basis: t.basis });
  const data = rows.map((r) => {
    const point: Record<string, number | null> = {
      year: r.year,
      taxable_income: display(r, r.taxable_income, real),
      magi: display(r, r.cliffs.magi.aca ?? r.agi, real),
    };
    for (const key of labels.keys()) {
      const t = r.thresholds.find((x) => x.key === key);
      point[key] = t ? display(r, t.amount, real) : null; // a gap where the line doesn't apply
    }
    return point;
  });
  const top = Math.max(1, ...data.map((d) => Math.max(d.taxable_income ?? 0, d.magi ?? 0)));
  const shown = [...labels.entries()].filter(([key]) =>
    data.some((d) => d[key] !== null && (d[key] as number) <= top * RANGE),
  );
  const names: Record<string, string> = {
    taxable_income: "Taxable income",
    magi: "Income for the ACA test (MAGI)",
    // Cliff lines name their own test; bracket edges say they compare with taxable income.
    ...Object.fromEntries(
      shown.map(([k, v]) => [
        k,
        v.basis === "magi"
          ? thresholdLabel(v.label)
          : `${thresholdLabel(v.label)} (taxable income)`,
      ]),
    ),
  };
  return { data, top, shown, names };
}

export default function CliffChart({ rows, real }: { rows: YearRow[]; real: boolean }) {
  const { data, top, shown, names } = cliffSeries(rows, real);
  return (
    <figure className="chart" aria-label="Taxable income and MAGI against bracket and cliff lines">
      <figcaption>
        Taxable income and MAGI against bracket edges and cliff lines (
        {real ? "start-year dollars" : "nominal dollars"}). Brackets compare with taxable income,
        cliffs with MAGI; a Medicare surcharge (IRMAA) line is the tier that this year&apos;s MAGI
        sets two years later.
      </figcaption>
      <ResponsiveContainer width="100%" height={320}>
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="#e6e6e3" vertical={false} />
          <XAxis dataKey="year" tick={{ fill: "#52514e", fontSize: 12 }} stroke="#c3c2b7" />
          <YAxis
            tickFormatter={(v: number) => compact.format(v)}
            tick={{ fill: "#52514e", fontSize: 12 }}
            stroke="#c3c2b7"
            width={72}
            domain={[0, Math.ceil(top * RANGE)]}
            allowDataOverflow
          />
          <Tooltip
            formatter={(value, name) => [money(Number(value)), names[String(name)] ?? name]}
            labelFormatter={(label) => `Year ${label}`}
          />
          <Legend formatter={(key: string) => names[key] ?? key} />
          {shown.map(([key, v]) => (
            <Line
              key={key}
              type="stepAfter"
              dataKey={key}
              name={key}
              stroke={v.basis === "magi" ? CLIFF_INK : BRACKET_INK}
              strokeWidth={key === "aca_target" ? 3 : v.basis === "magi" ? 2 : 1}
              strokeDasharray={v.basis === "magi" ? "8 3" : "3 3"}
              dot={false}
              activeDot={false}
              isAnimationActive={false}
            />
          ))}
          <Line
            type="monotone"
            dataKey="taxable_income"
            name="taxable_income"
            stroke={SERIES_COLORS[0]}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, stroke: "#fcfcfb", strokeWidth: 2 }}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="magi"
            name="magi"
            stroke={SERIES_COLORS[1]}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, stroke: "#fcfcfb", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
      <details className="chart-lines">
        <summary>Lines shown ({shown.length + 2})</summary>
        <ul>
          {[
            ...shown.map(([key, v]) => ({
              key,
              color: v.basis === "magi" ? CLIFF_INK : BRACKET_INK,
            })),
            { key: "magi", color: SERIES_COLORS[1] },
            { key: "taxable_income", color: SERIES_COLORS[0] },
          ].map((l) => (
            <li key={l.key}>
              <span className="chart-line-swatch" style={{ background: l.color }} />
              {names[l.key] ?? l.key}
            </li>
          ))}
        </ul>
      </details>
    </figure>
  );
}
