const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function money(value: number): string {
  return usd.format(Math.round(value) === 0 ? 0 : value);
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

export function percent(fraction: string | number, digits = 1): string {
  return `${(Number(fraction) * 100).toFixed(digits)}%`;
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
