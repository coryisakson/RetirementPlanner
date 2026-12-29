import type { FieldChange, Scenario } from "./api";
import { serverLabel } from "./errors";

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function walk(path: string, a: unknown, b: unknown, out: FieldChange[]) {
  if (a === undefined && b === undefined) return;
  if (a === undefined) return void out.push({ path, kind: "added", a, b });
  if (b === undefined) return void out.push({ path, kind: "removed", a, b });
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) walk(`${path}[${i}]`, a[i], b[i], out);
    return;
  }
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) walk(path ? `${path}.${k}` : k, a[k], b[k], out);
    return;
  }
  if (a !== b) out.push({ path, kind: "changed", a, b });
}

/** Field-by-field differences of two scenarios, in path order (the client-side counterpart of the
 * versions diff API, which only compares two SAVED versions). Key order does not matter. */
export function diffScenarios(a: unknown, b: unknown): FieldChange[] {
  const out: FieldChange[] = [];
  walk("", a, b, out);
  return out;
}

/** A decimal string without its trailing zeros ("105000.00" → "105000"), else `showValue`. */
const brief = (v: unknown) =>
  typeof v === "string" && /^-?\d+\.\d+$/.test(v) ? String(Number(v)) : showValue(v);

/** A version note written from what changed since the saved version ("Spending › Yearly
 * spending 105000 → 95000"), at most two changes and a count of the rest; "" when none. */
export function suggestNote(saved: unknown, current: unknown, scenario?: Scenario): string {
  const changes = diffScenarios(saved, current);
  const shown = changes.slice(0, 2).map((c) => {
    const label = serverLabel(c.path.replace(/\[(\d+)\]/g, ".$1"), scenario);
    if (c.kind === "added") return `${label} added`;
    if (c.kind === "removed") return `${label} removed`;
    return `${label} ${brief(c.a)} → ${brief(c.b)}`;
  });
  const more = changes.length > 2 ? ` and ${changes.length - 2} more` : "";
  return shown.join("; ") + more;
}

/** A value for the change list: short, readable, never an exception. */
export function showValue(v: unknown): string {
  if (v === undefined || v === null) return "(none)";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
