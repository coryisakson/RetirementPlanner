import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SERIES_COLORS } from "./BalanceChart";
import { money } from "./format";

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

export interface ConversionPoint {
  year: number;
  deflator: string;
  conversion: string; // nominal
  before?: string; // nominal, the plan as entered (optimizer before/after)
  room?: string | null; // nominal MAGI room left under the ACA cap after the conversion (cap set)
}

/** Roth conversions per year as bars; with `before`, the plan as entered beside the new one. */
export default function ConversionChart({
  points,
  real,
  afterLabel = "Roth conversions",
  beforeLabel = "Plan as entered",
}: {
  points: ConversionPoint[];
  real: boolean;
  afterLabel?: string;
  beforeLabel?: string;
}) {
  const scale = (p: ConversionPoint, v: string | undefined) =>
    v === undefined ? 0 : real ? Number(v) / Number(p.deflator) : Number(v);
  const withBefore = points.some((p) => p.before !== undefined);
  const withRoom = points.some((p) => p.room != null);
  const data = points.map((p) => ({
    year: p.year,
    after: scale(p, p.conversion),
    ...(withBefore ? { before: scale(p, p.before) } : {}),
    ...(withRoom ? { room: p.room == null ? null : scale(p, p.room) } : {}),
  }));
  const names: Record<string, string> = {
    after: afterLabel,
    before: beforeLabel,
    room: "MAGI room left under your ACA cap",
  };
  const total = data.reduce((s, d) => s + d.after, 0);
  if (!data.some((d) => d.after > 0 || (d.before ?? 0) > 0))
    return (
      <p className="muted" data-testid="no-conversions">
        No Roth conversions in this run.
      </p>
    );
  return (
    <figure className="chart" aria-label="Roth conversions per year">
      <figcaption>
        Roth conversions per year ({real ? "start-year dollars" : "nominal dollars"}); total{" "}
        {money(total)}
        {withBefore ? ", beside the plan as entered" : ""}.
        {withRoom && " The line is the MAGI room still left under your ACA cap after converting."}
      </figcaption>
      <ResponsiveContainer width="100%" height={260}>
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
            formatter={(value, name) => [money(Number(value)), names[String(name)] ?? name]}
            labelFormatter={(label) => `Year ${label}`}
          />
          <Legend formatter={(key: string) => names[key] ?? key} />
          {withBefore && (
            <Bar dataKey="before" name="before" fill="#a3a29c" isAnimationActive={false} />
          )}
          <Bar dataKey="after" name="after" fill={SERIES_COLORS[0]} isAnimationActive={false} />
          {withRoom && (
            <Line
              type="stepAfter"
              dataKey="room"
              name="room"
              stroke={SERIES_COLORS[1]}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, stroke: "#fcfcfb", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </figure>
  );
}
