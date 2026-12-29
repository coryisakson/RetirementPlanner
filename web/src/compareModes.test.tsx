// Results-pages review slice P-S8: the Compare tab has one picker, "Compare this plan with …",
// whose modes are the pinned versions, a strategy preset, an ACA income limit, a location timeline
// (the old Locations compare tab) and another plan or version. The old ?out=locations link opens
// the places mode, and History links in both ways.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COMPARE_MODES, defaultCompareMode } from "./CompareModes";
import ProjectionPage, { OUTPUT_TABS } from "./ProjectionPage";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

let scrolled: string[] = [];
beforeEach(() => {
  scrolled = [];
  window.localStorage.setItem("rp.navInputs", "0");
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.removeItem("rp.pins.1");
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (n: ReactNode) =>
  render(<QueryClientProvider client={client()}>{n}</QueryClientProvider>);

function openPage(hash: string) {
  window.history.replaceState(null, "", `/#/plans/1${hash}`);
  return wrap(<ProjectionPage planId={1} />);
}

const selected = () =>
  screen
    .getAllByRole("tab")
    .filter((t) => t.getAttribute("aria-selected") === "true")
    .map((t) => t.getAttribute("aria-controls"));

const picker = () => screen.getByLabelText("Compare this plan with") as HTMLSelectElement;

test("Locations compare is no longer its own results tab", () => {
  const ids = OUTPUT_TABS.map((t) => t.id as string);
  expect(ids).not.toContain("locations");
  expect(ids).toContain("compare");
  expect(OUTPUT_TABS.map((t) => t.short)).not.toContain("Compare places");
});

test("the picker lists the five modes in the review's order", () => {
  expect(COMPARE_MODES.map((m) => m.label)).toEqual([
    "A pinned version",
    "A strategy preset",
    "An ACA income limit",
    "Where to live",
    "Another plan or version",
  ]);
  expect(defaultCompareMode(0)).toBe("strategy");
  expect(defaultCompareMode(1)).toBe("strategy");
  expect(defaultCompareMode(2)).toBe("pinned");
});

test("Compare opens with its answer, then one picker; only the chosen mode shows", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=compare");
  await screen.findByRole("region", { name: "Compare strategies" });
  const panel = document.getElementById("output-panel-compare")!;
  expect(panel.querySelector("p, h3, select")).toHaveClass("page-answer");
  expect(picker().value).toBe("strategy");
  expect(within(panel).queryByRole("region", { name: "Compare where to live" })).toBeNull();

  fireEvent.change(picker(), { target: { value: "places" } });
  expect(within(panel).getByRole("region", { name: "Compare where to live" })).toBeVisible();
  expect(within(panel).queryByRole("region", { name: "Compare strategies" })).toBeNull();
  // One answer per page: the places mode's own sentence is not a second page answer.
  expect(panel.querySelectorAll(".page-answer")).toHaveLength(1);
});

test("a run in one mode is kept when switching to another and back", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=compare");
  fireEvent.click(await screen.findByRole("button", { name: "Compare strategies" }));
  expect(await screen.findByRole("table", { name: "Strategy comparison" })).toBeVisible();
  fireEvent.change(picker(), { target: { value: "places" } });
  expect(screen.queryByRole("table", { name: "Strategy comparison" })).toBeNull();
  fireEvent.change(picker(), { target: { value: "strategy" } });
  expect(screen.getByRole("table", { name: "Strategy comparison" })).toBeVisible();
});

test("an old ?out=locations link opens Compare in the places mode", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=locations");
  await screen.findByRole("region", { name: "Compare where to live" });
  expect(selected()).toEqual(["output-panel-compare"]);
  expect(window.location.hash).toBe("#/plans/1?out=compare");
  expect(picker().value).toBe("places");
  await waitFor(() => expect(scrolled).toContain("compare-places"));
});

test("with two pins the picker starts on the pinned versions", async () => {
  window.localStorage.setItem(
    "rp.pins.1",
    JSON.stringify([
      { plan_id: 1, version: 1, label: "Fixed · Simple order", lifetime_tax: null },
      { plan_id: 1, version: 2, label: "Fixed · Proportional", lifetime_tax: null },
    ]),
  );
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=compare");
  expect(await screen.findByRole("button", { name: "Compare pinned options" })).toBeVisible();
  expect(picker().value).toBe("pinned");
});

test("another plan or version: links to the scenario page and to History's version compare", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=compare");
  await screen.findByRole("region", { name: "Compare strategies" });
  fireEvent.change(picker(), { target: { value: "other" } });
  const part = document.getElementById("compare-other")!;
  expect(
    within(part).getByRole("link", { name: "Compare with another plan or version" }),
  ).toHaveAttribute("href", "#/compare");
  fireEvent.click(within(part).getByRole("button", { name: "Compare versions of this plan" }));
  // History is a toolbar item (P-S9), so no sidebar tab is selected.
  expect(await screen.findByRole("region", { name: "Version history" })).toBeVisible();
  expect(selected()).toEqual([]);
});

test("History links into Compare", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=history");
  const history = await screen.findByRole("region", { name: "Version history" });
  const link = within(history).getByRole("link", { name: "Open Compare" });
  expect(link).toHaveAttribute("href", "#/plans/1?out=compare");
  // jsdom does not follow hash links: set the hash the way a click would.
  window.location.hash = link.getAttribute("href")!;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await waitFor(() => expect(selected()).toEqual(["output-panel-compare"]));
});
