import type { ProjectionResult } from "./api";
import { overAcaText } from "./incomeCliff";
import { shortfallLabel } from "./shortfall";

/** A problem the browser reports on a field in the inputs (out of range, bad date) or on a list
 * row (`data-row-invalid`). `el` is the live element so "Go to field" can focus it. */
export interface FieldIssue {
  key: string;
  /** The input tab, or "budget-market" for the Budget and Market panel. */
  tab: string;
  label: string;
  message: string;
  el: HTMLElement;
  /** The server would refuse it too (a blank date, overlapping rows): Save stops at it. Out of
   * range values from a loaded plan are listed but do not stop Save. */
  blocking?: boolean;
}

/** One row of the issues fly-out. `errors` are "Fix these first", `warnings` are "Heads up". */
export interface IssueRow {
  key: string;
  label: string;
  message: string;
  /** Warnings only. */
  severity?: "High" | "Medium";
  /** Absent when there is nowhere to go (a generic run error). */
  go?: () => void;
  goLabel?: string;
}

export interface ServerError {
  path: string;
  message: string;
}

/** The 422 text is "path: message; path: message" (see `api.ts`). One entry per error. */
export function parseServerErrors(text: string): ServerError[] {
  return text
    .split("; ")
    .map((part) => {
      const at = part.indexOf(": ");
      return at < 0
        ? { path: "", message: part }
        : { path: part.slice(0, at), message: part.slice(at + 2) };
    })
    .filter((e) => e.message !== "");
}

const words = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** "accounts.0.balance" -> "Accounts, item 1, Balance". */
export function pathLabel(path: string): string {
  if (!path) return "The plan";
  return path
    .split(".")
    .map((seg) => (/^\d+$/.test(seg) ? `item ${Number(seg) + 1}` : words(seg)))
    .join(", ");
}

const PLAIN: [RegExp, string][] = [
  [/^field required$/i, "This field is required."],
  [/^input should be a (valid )?number/i, "Enter a number."],
  [/^input should be a (valid )?integer/i, "Enter a whole number."],
  [/^input should be a valid date/i, "Enter a valid date."],
  [/^input should be greater than or equal to (.+)$/i, "Must be at least $1."],
  [/^input should be less than or equal to (.+)$/i, "Must be at most $1."],
  [/^input should be greater than (.+)$/i, "Must be more than $1."],
  [/^input should be less than (.+)$/i, "Must be less than $1."],
];

/** A validation message in plain words, ending in a full stop. Unknown text is kept as written. */
export function plainMessage(msg: string): string {
  const m = msg.trim();
  for (const [re, to] of PLAIN) if (re.test(m)) return m.replace(re, to);
  const s = m.charAt(0).toUpperCase() + m.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** "Enter a number between 50 and 120." (or the one limit there is). */
export function rangeText(min: string | number | undefined, max: string | number | undefined) {
  const lo = min === undefined || min === "" ? null : min;
  const hi = max === undefined || max === "" ? null : max;
  if (lo !== null && hi !== null) return `Enter a number between ${lo} and ${hi}.`;
  if (lo !== null) return `Must be at least ${lo}.`;
  return `Must be at most ${hi}.`;
}

/** Why the browser rejects a field, in plain words (never the browser's own message). */
export function browserMessage(f: HTMLInputElement): string {
  const v = f.validity;
  // A number box's own message (see NumberInput), set as its custom validity.
  if (v.customError && f.dataset.numberInput !== undefined)
    return plainMessage(f.validationMessage);
  if (f.type === "date" && (v.valueMissing || v.badInput)) return "Enter a date.";
  if (v.valueMissing) return "This field is required.";
  if (v.rangeUnderflow || v.rangeOverflow) return rangeText(f.min, f.max);
  if (v.stepMismatch) return "Enter a whole number.";
  if (v.badInput || v.typeMismatch || v.patternMismatch) return "Enter a valid value.";
  return f.validationMessage ? plainMessage(f.validationMessage) : "Enter a valid value.";
}

/** The field's visible label, after the name of the person or item it belongs to when its group
 * says one (`data-issue-prefix`): "Alex › Birth date". */
export function fieldName(f: HTMLInputElement, withPrefix = true): string {
  const aria = f.getAttribute("aria-label");
  const label = f.closest("label");
  const span = label?.querySelector(":scope > span");
  const own = aria || (span ?? label)?.textContent?.trim() || "Field";
  const prefix = withPrefix ? issuePrefix(f) : null;
  return prefix && !aria ? `${prefix} › ${own}` : own;
}

/** The person or item a field belongs to, when its group names one. */
export const issuePrefix = (el: Element) =>
  el.closest("[data-issue-prefix]")?.getAttribute("data-issue-prefix") ?? null;

/** The fields and list rows under `root` that the browser rejects, tagged with their `tab`. */
export function collectInvalid(root: Element | null | undefined, tab: string): FieldIssue[] {
  const out: FieldIssue[] = [];
  root?.querySelectorAll("input, select").forEach((el, i) => {
    const f = el as HTMLInputElement;
    if (f.validity.valid) return;
    out.push({
      key: `${tab}:field:${i}`,
      tab,
      label: fieldName(f),
      message: browserMessage(f),
      el: f,
      // A blank required field (a date) is refused by the server too.
      blocking: f.validity.valueMissing || f.validity.badInput,
    });
  });
  root?.querySelectorAll("[data-row-invalid]").forEach((el, i) => {
    const edit = el.closest("tr")?.querySelector("[data-edit]");
    // A row outside a list table (a coverage period) names itself and focuses its first field.
    const group = el.closest("[role=group]");
    out.push({
      key: `${tab}:row:${i}`,
      tab,
      label:
        el.getAttribute("data-row-label") ||
        edit?.getAttribute("aria-label")?.replace(/^Edit /, "") ||
        "List item",
      message: plainMessage(el.getAttribute("title") ?? "This item has a problem"),
      el: (edit ? el : (group?.querySelector<HTMLElement>("input, select") ?? el)) as HTMLElement,
      blocking: el.hasAttribute("data-row-blocking"),
    });
  });
  return out;
}

/** A stable string for comparing two issue lists (the elements themselves are not compared). */
export const issueSignature = (list: FieldIssue[]) =>
  JSON.stringify(list.map((i) => [i.key, i.label, i.message, !!i.blocking]));

const years = (list: number[]) =>
  list.length > 3 ? `${list.slice(0, 3).join(", ")}…` : list.join(", ");

export interface Warning {
  key: string;
  text: string;
  severity: "High" | "Medium";
  /** Where to look: a results tab, or an input tab. */
  open: { kind: "output" | "input"; id: string };
}

/** What the projection itself flags (not input mistakes), most serious first. */
export function projectionWarnings(result: ProjectionResult | null | undefined): Warning[] {
  if (!result) return [];
  const s = result.summary;
  const list: Warning[] = [];
  if (s.shortfall_years.length > 0)
    list.push({
      key: "shortfall",
      text: `${shortfallLabel(s.shortfall_years)}: spending is not fully covered`,
      severity: "High",
      open: { kind: "output", id: "projection" },
    });
  if (s.over_aca_cliff_years.length > 0)
    list.push({
      key: "over-cliff",
      text: overAcaText(s.over_aca_cliff_years, s.lifetime_aca_cliff_loss),
      severity: "High",
      open: { kind: "output", id: "cliffs" },
    });
  const penaltyYears = result.rows.filter((r) => r.penalties.length > 0).map((r) => r.year);
  if (penaltyYears.length > 0)
    list.push({
      key: "penalties",
      text: `Early-withdrawal penalty in ${years(penaltyYears)}`,
      severity: "High",
      open: { kind: "output", id: "projection" },
    });
  if (s.near_cliff_years.length > 0)
    list.push({
      key: "near-cliff",
      text: `Near a cliff in ${years(s.near_cliff_years)}`,
      severity: "Medium",
      open: { kind: "output", id: "cliffs" },
    });
  if (s.irmaa_missing_lookback_years.length > 0)
    list.push({
      key: "irmaa-lookback",
      text: `IRMAA prior-year income missing for ${years(s.irmaa_missing_lookback_years)}`,
      severity: "Medium",
      open: { kind: "input", id: "health" },
    });
  const unknownYears = result.rows
    .filter((r) => (r.unknown_costs ?? []).length > 0)
    .map((r) => r.year);
  if (unknownYears.length > 0)
    list.push({
      key: "unknown-costs",
      text: `Some costs are left out (an input is blank) in ${years(unknownYears)}`,
      severity: "Medium",
      open: { kind: "output", id: "projection" },
    });
  return list;
}
