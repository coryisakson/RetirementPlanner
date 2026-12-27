// Results-pages review slice P-S6: the Waterfall and Cliffs tabs (and the FEIE results that sat
// under Locations compare) are one "Taxes and cliffs" tab. The old tab ids still work: in a link
// or bookmark, from the chat's show_tab, and from in-page links, each opens the new tab at the
// matching section.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FeieYear, ProjectionResult } from "./api";
import ProjectionPage, { OUTPUT_TABS } from "./ProjectionPage";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, openTab } from "./testServer";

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
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function openPage(hash: string) {
  window.history.replaceState(null, "", `/#/plans/1${hash}`);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (n: ReactNode) => <QueryClientProvider client={client}>{n}</QueryClientProvider>;
  return render(wrap(<ProjectionPage planId={1} />));
}

const selected = () =>
  within(screen.getByRole("tablist", { name: "Results" }))
    .getAllByRole("tab")
    .filter((t) => t.getAttribute("aria-selected") === "true")
    .map((t) => t.getAttribute("aria-controls"));

test("one Taxes and cliffs tab replaces Waterfall and Cliffs", () => {
  const ids = OUTPUT_TABS.map((t) => t.id as string);
  expect(ids).toContain("taxes");
  expect(ids).not.toContain("waterfall");
  expect(ids).not.toContain("cliffs");
  // In the place the Waterfall had, after Withdrawals.
  expect(ids.indexOf("taxes")).toBe(ids.indexOf("strategy") + 1);
  expect(OUTPUT_TABS.find((t) => t.id === "taxes")!.label).toBe("Taxes and cliffs");
});

test("the tab holds the waterfall, the RMD threshold and the cliff chart under one answer", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=taxes");
  await screen.findByRole("region", { name: "Income waterfall" });
  const panel = document.getElementById("output-panel-taxes")!;
  expect(within(panel).getByRole("region", { name: "RMD tax threshold" })).toBeInTheDocument();
  expect(
    within(panel).getByRole("figure", {
      name: /Taxable income and MAGI against bracket and cliff/,
    }),
  ).toBeInTheDocument();
  expect(within(panel).getByTestId("near-cliff-margin")).toHaveTextContent("$5,000");
  // One answer: when income tax is due, then the years over or near a line.
  const answers = panel.querySelectorAll(".page-answer");
  expect(answers).toHaveLength(1);
  expect(answers[0].textContent).toMatch(/income tax|RMD/);
  expect(answers[0].textContent).toMatch(/Over an income line: .*Within \$5,000 below a line:/);
  // One h2 (the page's); the sections are h3, in order: waterfall, then cliffs.
  expect(screen.getByRole("heading", { level: 2, name: "Taxes and cliffs" })).toBeInTheDocument();
  expect(panel.querySelectorAll("h2")).toHaveLength(0);
  const waterfall = document.getElementById("taxes-waterfall")!;
  const cliffs = document.getElementById("taxes-cliffs")!;
  expect(waterfall.compareDocumentPosition(cliffs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(cliffs).getByRole("heading", { level: 3 })).toBeInTheDocument();
});

test.each([
  ["cliffs", "taxes-cliffs"],
  ["waterfall", "taxes-waterfall"],
])("an old ?out=%s link opens Taxes and cliffs at its section", async (old, section) => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage(`?out=${old}`);
  await screen.findByRole("region", { name: "Income waterfall" });
  expect(selected()).toEqual(["output-panel-taxes"]);
  expect(window.location.hash).toBe("#/plans/1?out=taxes");
  await waitFor(() => expect(scrolled).toContain(section));
});

test("a tab id named like an Object method is not treated as a retired id", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=toString");
  await screen.findByRole("tablist", { name: "Results" });
  expect(selected()).toEqual(["output-panel-overview"]);
  expect(window.location.hash).toBe("#/plans/1?out=toString");
});

test("the chat's show_tab with an old id (a hash change) opens the new tab at its section", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=projection");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  window.location.hash = "#/plans/1?out=cliffs";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await waitFor(() => expect(selected()).toEqual(["output-panel-taxes"]));
  await waitFor(() => expect(scrolled).toContain("taxes-cliffs"));
});

test("Overview's cliff issue opens Taxes and cliffs at the cliffs section", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("");
  const issues = await screen.findByRole("list", { name: "Top issues" });
  const item = within(issues).getAllByText(/cliff/i)[0].closest("li") as HTMLElement;
  fireEvent.click(within(item).getByRole("button", { name: "Open" }));
  expect(selected()).toEqual(["output-panel-taxes"]);
  await waitFor(() => expect(scrolled).toContain("taxes-cliffs"));
  expect(window.location.hash).toBe("#/plans/1?out=taxes");
});

const FEIE: FeieYear = {
  people: [
    {
      owner: "taxpayer",
      test: "bona_fide_residence",
      eligible: true,
      qualifying_days: 365,
      days_in_year: 365,
      foreign_earned_income: "120000",
      limit: "132900.00",
      exclusion: "120000.00",
      housing_exclusion: "0",
      housing_deduction: "0",
      total_exclusion: "120000.00",
      ira_compensation_excluded: "120000.00",
      warning: null,
      lines: {},
    },
  ],
  excluded: "120000",
  housing_deduction: "0",
  stacking_effect: "3200",
  federal_tax: "6116",
  federal_tax_without: "21940",
  foreign_tax_credit: "0",
  foreign_tax_credit_without: "15000",
  tax_saved: "824",
  notes: [],
};

test("FEIE results sit on Taxes and cliffs, not on Compare places", async () => {
  const server = fakeServer();
  server.addPlan("Our plan", SAMPLE);
  const result: ProjectionResult = {
    ...RESULT,
    rows: [{ ...RESULT.rows[0], feie: FEIE }, ...RESULT.rows.slice(1)],
  };
  server.run = () =>
    new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  openPage("?out=taxes");
  const feie = await screen.findByRole("region", { name: "Foreign earned income exclusion" });
  expect(feie.closest("[role=tabpanel]")).toHaveAttribute("id", "output-panel-taxes");
  openTab("Locations compare");
  expect(
    within(document.getElementById("output-panel-locations")!).queryByRole("region", {
      name: "Foreign earned income exclusion",
    }),
  ).toBeNull();
});
