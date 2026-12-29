import { ApiError, type CoveragePeriod, type Scenario } from "./api";
import { parseServerErrors, plainMessage } from "./issues";

/** One server validation error as the user reads it: the visible label ("Alex › Birth date")
 * and a plain message ("Enter a date."). Never a dotted path or Pydantic's own words. */
export interface PlainIssue {
  label: string;
  message: string;
}

/** Names the user sees for a section of the scenario (the heading or field label on screen). */
const SECTIONS: Record<string, string> = {
  name: "Scenario name",
  filing_status: "Filing status",
  start_year: "Start year",
  end_year: "End year",
  accounts: "Accounts",
  spending: "Spending",
  health: "Health care",
  law: "Health care",
  locations: "Places",
  location: "Where you live",
  location_timeline: "Where you live",
  assumptions: "Assumptions",
  mortgage: "Mortgage",
  home: "Home",
  properties: "Property",
  estate: "Heirs",
  strategies: "Strategy",
  // Rule tables (a run blocked by an unverified value).
  rmd: "RMD rules",
  aca: "ACA rules",
  irmaa: "IRMAA rules",
  federal: "Federal tax rules",
  social_security: "Social Security rules",
};

/** Field labels that differ from the field's own words. */
const FIELDS: Record<string, string> = {
  pia_monthly: "Monthly benefit at full retirement age",
  claim_age_years: "Claim age",
  slcsp_annual: "Benchmark premium",
  premium_annual: "Your plan's premium",
  one_off: "One-time costs",
  annual: "Yearly spending",
};

const words = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const fieldWords = (seg: string) => FIELDS[seg] ?? words(seg);

/** The person's entered name, else "You" / "Your spouse" (never the role id). */
export function personLabel(scenario: Scenario | undefined, owner: string): string {
  const p =
    owner === "taxpayer" ? scenario?.taxpayer : owner === "spouse" ? scenario?.spouse : null;
  const name = p?.name?.trim();
  if (name) return name;
  return owner === "spouse" ? "Your spouse" : owner === "taxpayer" ? "You" : words(owner);
}

/** The path without the request's own prefixes ("body.", "scenario."). */
export const barePath = (path: string) => path.replace(/^(body\.)?(scenario\.)?/, "");
const bare = barePath;

/** "taxpayer.birth_date" -> "Alex › Birth date"; "accounts.1.balance" -> "Savings › Balance". */
export function serverLabel(path: string, scenario?: Scenario): string {
  // A rule path's row index ("by_birth_date[3]") is not something the user can look up.
  const segs = bare(path)
    .replace(/\[\d+\]/g, "")
    .split(".")
    .filter((s) => s !== "");
  if (segs.length === 0) return "The plan";
  const [head, ...rest] = segs;
  const parts: string[] = [];
  if (head === "taxpayer" || head === "spouse") parts.push(personLabel(scenario, head));
  else if (head === "accounts" && /^\d+$/.test(rest[0] ?? "")) {
    const i = Number(rest.shift());
    const plan = scenario?.accounts[i];
    parts.push(plan?.account.name?.trim() || `Account ${i + 1}`);
    // The editor shows the account's fields directly ("Balance"), not "Account › Balance".
    if (rest[0] === "account") rest.shift();
  } else parts.push(SECTIONS[head] ?? words(head));
  for (const seg of rest) {
    if (/^\d+$/.test(seg)) parts.push(`item ${Number(seg) + 1}`);
    else parts.push(fieldWords(seg));
  }
  return parts.join(" › ");
}

/** Per coverage row, the first year it shares with an earlier row of the same person (the
 * server's overlap check, `HealthPlan._no_overlap`); null for a row that overlaps none. */
export function coverageOverlaps(coverage: CoveragePeriod[]): (number | null)[] {
  return coverage.map((a, i) => {
    for (const b of coverage.slice(0, i)) {
      if (a.person !== b.person) continue;
      if (a.start_year <= (b.end_year ?? Infinity) && b.start_year <= (a.end_year ?? Infinity))
        return Math.max(a.start_year, b.start_year);
    }
    return null;
  });
}

/** The first overlap of one person's coverages (any person when not given); null when none. */
export function coverageOverlap(
  scenario: Scenario | undefined,
  person?: string,
): { person: string; year: number; index: number } | null {
  const rows = scenario?.health?.coverage ?? [];
  const years = coverageOverlaps(rows);
  const index = years.findIndex(
    (y, i) => y !== null && (person === undefined || rows[i].person === person),
  );
  return index < 0 ? null : { person: rows[index].person, year: years[index]!, index };
}

/** "Alex has two coverages in 2031." */
export function overlapText(scenario: Scenario | undefined, person: string, year?: number) {
  const who = personLabel(scenario, person);
  const verb = who === "You" ? "have" : "has";
  return year === undefined
    ? `${who} ${verb} two coverages for the same years.`
    : `${who} ${verb} two coverages in ${year}.`;
}

/** Known server messages in the user's words; the rest via `plainMessage`. */
function serverMessage(message: string, scenario?: Scenario): string {
  const m = message.replace(/^(Value error|Assertion failed),\s*/i, "").trim();
  const overlap = /^coverage periods for (\w+) overlap$/i.exec(m);
  if (overlap) {
    const who = overlap[1];
    return overlapText(scenario, who, coverageOverlap(scenario, who)?.year);
  }
  if (/^input should be a valid date/i.test(m)) return "Enter a date.";
  // Field names inside a message ("end_year is before start_year") read as words.
  return plainMessage(m.replace(/\b([a-z]+)_([a-z_]+)\b/g, (s) => s.replace(/_/g, " ")));
}

/** One server validation error in plain words, labelled as on screen. */
export function serverIssue(path: string, message: string, scenario?: Scenario): PlainIssue {
  return { label: serverLabel(path, scenario), message: serverMessage(message, scenario) };
}

interface ValidationItem {
  loc: (string | number)[];
  msg: string;
}

/** The path/message pairs of a 422 (from the structured detail when the error kept it). */
export function validationErrors(error: unknown): { path: string; message: string }[] {
  if (!(error instanceof ApiError) || error.status !== 422) return [];
  if (Array.isArray(error.detail))
    return (error.detail as ValidationItem[]).map((d) => ({
      path: d.loc.filter((p) => p !== "body").join("."),
      message: d.msg,
    }));
  return parseServerErrors(error.message);
}

// The message keeps its capital: it may start with a name ("Alex has two coverages…").
const joinIssues = (list: PlainIssue[]) => list.map((i) => `${i.label}: ${i.message}`).join(" · ");

/** Any error as one plain line, for save, draft, copy, run and the other requests. */
export function plainError(error: unknown, scenario?: Scenario): string {
  if (error instanceof TypeError)
    return "Can't reach the planner. Check that it is running, then try again.";
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  if (error instanceof ApiError) {
    const detail = error.detail as { blocked?: { path: string; needed_by: string }[] } | null;
    if (error.status === 409 && detail && Array.isArray(detail.blocked)) {
      const n = detail.blocked.length;
      return `This plan needs ${n === 1 ? "a tax rule value" : `${n} tax rule values`} that ${n === 1 ? "is" : "are"} not verified yet (${detail.blocked.map((b) => serverLabel(b.path)).join(", ")}), so it can't run.`;
    }
    const items = validationErrors(error);
    if (items.length > 0)
      return joinIssues(items.map((e) => serverIssue(e.path, e.message, scenario)));
    if (/^Request failed \(\d+\)$/.test(error.message))
      return error.status >= 500
        ? "The planner hit a problem. Try again; if it keeps happening, restart the app."
        : "The planner refused the request. Try again.";
  }
  return plainMessage(error.message);
}

const NOT_A_PLAN =
  "This isn't a plan file. Choose a file you exported from Retirement & Tax Planner (.json).";

/** An import failure in plain words (input-screens.md §15). */
export function importErrorText(error: unknown): string {
  if (error instanceof ApiError && error.status === 400) return NOT_A_PLAN;
  const items = validationErrors(error);
  if (items.some((e) => e.path === "format")) return NOT_A_PLAN;
  const version = items.find((e) => e.path === "export_version");
  if (version) {
    const m = /export_version (\d+); this app reads (\d+)/.exec(version.message);
    return m && Number(m[1]) < Number(m[2])
      ? "This file is from an older version of the app that this one can't read."
      : "This file is from a newer version of the app. Update the app, then try again.";
  }
  if (items.length > 0)
    return joinIssues(
      items.map((e) => {
        const v = /^versions\.(\d+)\.?(.*)$/.exec(e.path);
        if (!v) return serverIssue(e.path, e.message);
        const inner = serverIssue(v[2], e.message);
        return { label: `Version ${Number(v[1]) + 1} › ${inner.label}`, message: inner.message };
      }),
    );
  return plainError(error);
}
