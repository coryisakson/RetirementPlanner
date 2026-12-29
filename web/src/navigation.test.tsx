// Results-pages review slice P-S9: the sidebar shows the results in three groups (Results,
// Explore, Improve) with the review's names (§16), History moves to the toolbar, and Plan summary
// moves to the top of Inputs as "Review your inputs". Old links (?out=summary, the chat's
// show_tab("summary")) open the review; ?out=history still opens History.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage, { OUTPUT_TABS } from "./ProjectionPage";
import { SAMPLE } from "./testFixtures";
import { fakeServer, openHistory, openTab } from "./testServer";

beforeEach(() => window.localStorage.setItem("rp.navInputs", "0"));
afterEach(() => vi.restoreAllMocks());

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (n: ReactNode) =>
  render(<QueryClientProvider client={client()}>{n}</QueryClientProvider>);

function openPage(hash = "") {
  fakeServer().addPlan("Our plan", SAMPLE);
  window.history.replaceState(null, "", `/#/plans/1${hash}`);
  return wrap(<ProjectionPage planId={1} />);
}

const names = (list: string) =>
  within(screen.getByRole("tablist", { name: list }))
    .getAllByRole("tab")
    .map((t) => t.querySelector(".side-short")?.textContent);

const selectedTabs = () =>
  screen
    .getAllByRole("tab")
    .filter((t) => t.getAttribute("aria-selected") === "true")
    .map((t) => t.id);

test("the sidebar shows the results in three groups, with the review's names", async () => {
  openPage();
  await screen.findByRole("tablist", { name: "Results" });
  expect(names("Results")).toEqual([
    "Overview",
    "Year by year",
    "Taxes and cliffs",
    "Withdrawals",
    "Heirs",
  ]);
  expect(names("Explore")).toEqual(["Compare", "Market risk"]);
  expect(names("Improve")).toEqual(["Ideas", "Roth"]);
  expect(names("Inputs").at(-1)).toBe("Review");
  // Nine results tabs; neither History nor Plan summary is one of them.
  expect(OUTPUT_TABS).toHaveLength(9);
  const ids = OUTPUT_TABS.map((t) => t.id as string);
  expect(ids).not.toContain("history");
  expect(ids).not.toContain("summary");
  expect(screen.queryByRole("tab", { name: /history/i })).toBeNull();
  // Only one item is named "Where you live": the input tab.
  expect(screen.getAllByRole("tab", { name: /Where you live/ })).toHaveLength(1);
});

test("a tab in the Explore group is the one selected when it is shown", async () => {
  openPage();
  await screen.findByRole("tablist", { name: "Explore" });
  openTab("Market risk");
  expect(selectedTabs()).toEqual(["output-tab-montecarlo"]);
  expect(screen.getByRole("heading", { level: 2, name: "Market risk" })).toBeInTheDocument();
  expect(window.location.hash).toContain("out=montecarlo");
  // Each group keeps one item in the Tab order.
  for (const list of screen.getAllByRole("tablist")) {
    const focusable = within(list)
      .getAllByRole("tab")
      .filter((t) => t.getAttribute("tabindex") === "0");
    expect(focusable, list.getAttribute("aria-label") ?? "").toHaveLength(1);
  }
});

test("History is a toolbar button: it opens the versions and no sidebar item is selected", async () => {
  openPage();
  const toolbar = await screen.findByRole("form", { name: "Save version" });
  const button = within(toolbar).getByRole("button", { name: "History" });
  expect(button).not.toHaveAttribute("aria-pressed", "true");
  openHistory();
  expect(await screen.findByRole("table", { name: "Versions" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2, name: "Version history" })).toBeInTheDocument();
  expect(window.location.hash).toContain("out=history");
  expect(button).toHaveAttribute("aria-pressed", "true");
  expect(selectedTabs()).toEqual([]);
  // Kept mounted but hidden once a results tab is shown.
  openTab("Overview");
  expect(screen.getByRole("table", { name: "Versions", hidden: true })).not.toBeVisible();
  expect(button).toHaveAttribute("aria-pressed", "false");
});

test("?out=history still opens History", async () => {
  openPage("?out=history");
  expect(await screen.findByRole("table", { name: "Versions" })).toBeVisible();
});

test("Review your inputs is the last input tab and shows the plan summary", async () => {
  openPage();
  await screen.findByRole("tablist", { name: "Inputs" });
  openTab("Review your inputs");
  const summary = await screen.findByRole("region", { name: "Plan summary" });
  expect(summary).toBeVisible();
  expect(window.location.hash).toContain("in=review");
  expect(selectedTabs()).toEqual(["input-tab-review"]);
  openTab("You and your household");
  expect(screen.queryByRole("region", { name: "Plan summary" })).toBeNull();
});

test("the old ?out=summary link opens Inputs › Review your inputs", async () => {
  openPage("?out=summary");
  expect(await screen.findByRole("region", { name: "Plan summary" })).toBeVisible();
  await waitFor(() => expect(window.location.hash).toBe("#/plans/1?in=review"));
  expect(selectedTabs()).toEqual(["input-tab-review"]);
});

test("a chat link to the old summary tab while the plan is open lands on the review", async () => {
  openPage();
  await screen.findByRole("tablist", { name: "Results" });
  window.location.hash = "#/plans/1?out=summary";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(await screen.findByRole("region", { name: "Plan summary" })).toBeVisible();
  expect(selectedTabs()).toEqual(["input-tab-review"]);
});

test("Overview links to Review your inputs", async () => {
  openPage();
  const link = await screen.findByRole("button", { name: "Review your inputs" });
  fireEvent.click(link);
  expect(await screen.findByRole("region", { name: "Plan summary" })).toBeVisible();
});
