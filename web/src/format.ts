const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function money(value: number): string {
  return usd.format(Math.round(value) === 0 ? 0 : value);
}

const compact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Chart axis money: $1.2M, $450K. */
export const compactMoney = (value: number): string => compact.format(value);

/** The first three years of a list, then an ellipsis: "2031, 2032, 2033…". */
export const yearList = (list: number[]) =>
  list.length > 3 ? `${list.slice(0, 3).join(", ")}…` : list.join(", ");

/** A typed dollar amount of $0 or more (a new item's required money field starts as ""). */
export function isAmount(value: unknown): boolean {
  if (typeof value !== "string" && typeof value !== "number") return false;
  if (String(value).trim() === "") return false;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0;
}

const isoDate = (s: string | null | undefined) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "");

/** Whole years from a birth date to a date (both "YYYY-MM-DD"): the age on that day, counting
 * the birthday itself. Null when either date is missing or incomplete. */
export function ageOn(birth: string | null | undefined, day: string | null | undefined) {
  if (!isoDate(birth) || !isoDate(day)) return null;
  const years = Number(day!.slice(0, 4)) - Number(birth!.slice(0, 4));
  const age = day!.slice(5) < birth!.slice(5) ? years - 1 : years;
  return age >= 0 ? age : null;
}

/** "age 62" for the age on a date, or "" while it cannot be told (the hint next to a date box). */
export const ageOnText = (birth: string | null | undefined, day: string | null | undefined) => {
  const age = ageOn(birth, day);
  return age === null ? "" : `age ${age}`;
};

/** "age 62 in 2030": the age reached during a year (the year minus the birth year), or "". */
export function ageInYearText(birth: string | null | undefined, year: number | null | undefined) {
  if (!isoDate(birth) || year == null || !Number.isInteger(year)) return "";
  const age = year - Number(birth!.slice(0, 4));
  return age >= 0 && age <= 130 ? `age ${age} in ${year}` : "";
}

/** "Mar 5, 2031". */
export const shortDate = (d: Date) =>
  d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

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
  return shortDate(new Date(then));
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
  if (fraction == null || fraction === "") return "";
  return String(Number((Number(fraction) * 100).toFixed(4)));
}

/** A trace line value: money-looking amounts get a $ sign, small fractions stay as typed. */
export function traceValue(key: string, value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  if (/rate|factor|index|share|growth|divisor|months|rounds/.test(key)) return value;
  return money(n);
}
