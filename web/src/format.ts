const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function money(value: number): string {
  return usd.format(Math.round(value) === 0 ? 0 : value);
}

/** A typed dollar amount of $0 or more (a new item's required money field starts as ""). */
export function isAmount(value: unknown): boolean {
  if (typeof value !== "string" && typeof value !== "number") return false;
  if (String(value).trim() === "") return false;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0;
}

/** A stored UTC timestamp in the browser's local time, minutes precision. */
export function when(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** How long ago a stored timestamp was: "just now" (also for future values), minutes, hours, days,
 * then weeks up to 8 weeks, then the plain date. The caller shows `when(iso)` as the tooltip. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = new Date(iso).getTime();
  const minutes = Math.floor((now - then) / 60_000);
  if (!(minutes >= 1)) return "just now";
  const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (minutes < 60) return ago(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return ago(hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 7) return ago(days, "day");
  const weeks = Math.floor(days / 7);
  if (weeks < 8) return ago(weeks, "week");
  return new Date(then).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function percent(fraction: string | number, digits = 1): string {
  return `${(Number(fraction) * 100).toFixed(digits)}%`;
}

/** The projection's return_path text for people: "fixed (stocks 0.06, real_estate 0.04)" becomes
 * "Fixed returns: stocks 6%, real estate 4%". Other paths (simulations) pass through. */
export function describeReturnPath(path: string): string {
  const m = /^fixed \((.*)\)$/.exec(path);
  if (!m) return `returns ${path}`;
  const parts = m[1].split(", ").map((p) => {
    const [name, value] = p.split(" ");
    const pct = Number((Number(value) * 100).toFixed(2));
    return `${name.replace(/_/g, " ")} ${pct}%`;
  });
  return `fixed returns: ${parts.join(", ")}`;
}

/** Percent typed by the user (e.g. "6.5") to a decimal-string fraction ("0.065"). */
export function fromPercent(input: string): string {
  const n = Number(input);
  if (!Number.isFinite(n)) return "0";
  return String(Number((n / 100).toFixed(6)));
}

export function toPercent(fraction: string | null | undefined): string {
  if (fraction == null) return "";
  return String(Number((Number(fraction) * 100).toFixed(4)));
}

/** A trace line value: money-looking amounts get a $ sign, small fractions stay as typed. */
export function traceValue(key: string, value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  if (/rate|factor|index|share|growth|divisor|months|rounds/.test(key)) return value;
  return money(n);
}
