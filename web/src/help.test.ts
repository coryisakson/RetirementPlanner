import { expect, test } from "vitest";
import { EXPLAINERS, HELP, HELP_EXEMPT, HELP_SOURCES, sourceUrl, WHY } from "./help";

// Source text of every component, to find the help ids it uses.
const sources = import.meta.glob("./*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const code = Object.entries(sources)
  .filter(([file]) => !file.endsWith(".test.tsx"))
  .map(([, text]) => text)
  .join("\n");

const used = (re: RegExp) => new Set([...code.matchAll(re)].map((m) => m[1]));
// Ids passed as `help="id"`, or in a table next to the label (`"id"` as a string literal).
const passedHelp = used(/\bhelp="([\w.]+)"/g);
const quoted = (id: string) => code.includes(`"${id}"`);
const usedExplainers = used(/<Explainer id="([\w.]+)"/g);

test("every help id passed as a prop is registered", () => {
  expect([...passedHelp].filter((id) => !(id in HELP))).toEqual([]);
});

test("every registered help id is used by a component", () => {
  expect(Object.keys(HELP).filter((id) => !quoted(id))).toEqual([]);
});

test("every explainer id used is registered, and every registered one is used", () => {
  expect([...usedExplainers].filter((id) => !(id in EXPLAINERS))).toEqual([]);
  expect(Object.keys(EXPLAINERS).filter((id) => !usedExplainers.has(id))).toEqual([]);
});

test("every sourceKey resolves to an https URL in HELP_SOURCES", () => {
  const keys = [...Object.values(HELP), ...Object.values(EXPLAINERS)]
    .map((e) => e.sourceKey)
    .filter((k): k is string => k !== undefined);
  for (const k of keys) expect(sourceUrl(k), k).toMatch(/^https:\/\/[a-z.]+\/\S+$/);
});

test("every source is a host and path, and none is listed twice", () => {
  const paths = Object.values(HELP_SOURCES);
  for (const p of paths) expect(p).toMatch(/^[a-z.]+\.(gov|edu)\/\S+$/);
  expect(new Set(paths).size).toBe(paths.length);
});

test("help text is short and explainers stay within their limits", () => {
  for (const [id, e] of Object.entries(HELP)) {
    expect(e.short.length, id).toBeGreaterThan(0);
    expect(e.short.length, id).toBeLessThanOrEqual(240);
  }
  for (const [id, e] of Object.entries(EXPLAINERS)) {
    expect(e.body.length, id).toBeGreaterThanOrEqual(3);
    expect(e.body.length, id).toBeLessThanOrEqual(6);
    expect((e.simplifications ?? []).length, id).toBeLessThanOrEqual(4);
  }
});

test("the exemption list stays short", () => {
  expect(HELP_EXEMPT.length).toBeLessThanOrEqual(30);
});

test("every WHY entry has a body, and every sourceKey exists in HELP_SOURCES", () => {
  expect(Object.keys(WHY).sort()).toEqual([
    "cliff_costs",
    "ending_balance",
    "first_rmd",
    "lifetime_tax",
    "net_to_heirs",
    "social_security",
  ]);
  for (const [id, e] of Object.entries(WHY)) {
    expect(e.body.length, id).toBeGreaterThanOrEqual(2);
    expect(e.body.length, id).toBeLessThanOrEqual(4);
    for (const line of e.body) expect(line.trim().length, id).toBeGreaterThan(0);
    if (e.sourceKey) expect(HELP_SOURCES, id).toHaveProperty(e.sourceKey);
  }
});
