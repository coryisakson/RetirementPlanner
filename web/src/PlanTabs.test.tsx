import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OptimizerJob, Scenario } from "./api";
import { LocationsSection, MortgageSection } from "./LocationPanel";
import ProjectionPage, { OUTPUT_TABS, REVIEW_TAB } from "./ProjectionPage";
import { INPUT_TABS } from "./ScenarioForm";
import css from "./styles.css?raw";
import { MCCALL, RESULT, SAMPLE, STUTTGART } from "./testFixtures";
import {
  expandStrategyBar,
  fakeServer,
  legacyLanding,
  openHistory,
  openResultsTab,
  openTab,
  type FakeServer,
} from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function setup(): FakeServer {
  const server = fakeServer();
  server.addPlan("Our plan");
  return server;
}

function calls(server: FakeServer, url: string, method = "GET") {
  return server.fetchMock.mock.calls.filter(
    ([u, init]) =>
      String(u) === url && ((init as RequestInit | undefined)?.method ?? "GET") === method,
  );
}

/** `hidden`: the inputs may be in the hidden group (the sidebar shows one group at a time). */
async function openPage({ hidden = false } = {}) {
  const view = wrap(<ProjectionPage planId={1} />);
  const form = await screen.findByRole("form", { name: "Scenario", hidden });
  return { view, form };
}

function setSpending(_form: HTMLElement, value: string) {
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value },
  });
}

// --- toolbar --------------------------------------------------------------------------------------

test("Save names the version, Export sits in its menu, and a save makes a version", async () => {
  const server = setup();
  const { form } = await openPage();
  const toolbar = screen.getByRole("form", { name: "Save version" });
  const save = within(toolbar).getByRole("button", { name: "Save as version 2" });
  expect(save).toBeDisabled();
  expect(
    within(toolbar).getByRole("button", { name: "Export a backup file", hidden: true }),
  ).not.toBeVisible(); // in the closed save menu
  // Only one save control on the page.
  expect(screen.queryAllByRole("button", { name: /^Save/ })).toHaveLength(1);

  setSpending(form, "91000");
  expect(save).toBeEnabled();
  expect(save).toHaveClass("dirty");
  fireEvent.click(save);
  expect(await screen.findByText(/All saved · version 2/)).toBeInTheDocument();
  expect(calls(server, "/api/plans/1/versions", "POST")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Save as version 3" })).toBeDisabled();
});

test("Ctrl/Cmd+S saves, and leaving with unsaved edits asks first", async () => {
  const server = setup();
  const { form } = await openPage();
  const leave = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  expect(leave()).toBe(false);
  setSpending(form, "92000");
  expect(leave()).toBe(true);

  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  expect(await screen.findByText(/All saved · version 2/)).toBeInTheDocument();
  expect(calls(server, "/api/plans/1/versions", "POST")).toHaveLength(1);
  expect(leave()).toBe(false);
  // Clean: the shortcut does nothing.
  fireEvent.keyDown(window, { key: "s", metaKey: true });
  expect(calls(server, "/api/plans/1/versions", "POST")).toHaveLength(1);
});

// --- input tabs -----------------------------------------------------------------------------------

test("every input section is reachable through exactly one input tab", async () => {
  setup();
  const { form } = await openPage();
  // The sidebar (outside the form) lists the tabs: short labels shown, long labels as names.
  // "Review your inputs" (the plan summary, outside the form) comes last (UX I-S7).
  const tablist = screen.getByRole("tablist", { name: "Inputs" });
  const items = within(tablist).getAllByRole("tab");
  expect(items.map((t) => t.querySelector(".visually-hidden")?.textContent)).toEqual(
    [...INPUT_TABS, REVIEW_TAB].map((t) => t.label),
  );
  expect(items.map((t) => t.querySelector(".side-short")?.textContent)).toEqual(
    [...INPUT_TABS, REVIEW_TAB].map((t) => t.short),
  );
  const seen: string[] = [];
  for (const tab of INPUT_TABS) {
    fireEvent.click(within(tablist).getByRole("tab", { name: tab.label }));
    const panel = within(form).getByRole("tabpanel");
    expect(panel).toHaveAccessibleName(tab.label);
    for (const section of tab.sections) {
      expect(within(panel).getByText(section, { selector: "legend, button" })).toBeVisible();
      seen.push(section);
    }
    // No top-level section in the panel is missing from the list. A person's section is headed by
    // their name (I-S4: names, not roles), so it is told by `data-owner` instead.
    const legends = Array.from(
      panel.querySelectorAll(".tab-grid > fieldset:not([data-owner]) > legend"),
    ).map((l) => l.textContent);
    for (const l of legends) expect(tab.sections as readonly string[]).toContain(l);
  }
  expect(new Set(seen).size).toBe(seen.length);
});

test("input tabs: arrow keys, Home and End move the selection and focus", async () => {
  setup();
  const { form } = await openPage();
  const list = screen.getByRole("tablist", { name: "Inputs" });
  expect(list).toHaveAttribute("aria-orientation", "vertical");
  const tabs = within(list).getAllByRole("tab");
  // Review your inputs is last; the inputs still open on the household tab.
  const last = tabs[tabs.length - 1];
  expect(last).toHaveAccessibleName(REVIEW_TAB.label);
  expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  expect(tabs[0]).toHaveAttribute("tabindex", "0");
  expect(last).toHaveAttribute("tabindex", "-1");
  tabs[0].focus();
  fireEvent.keyDown(tabs[0], { key: "ArrowDown" });
  expect(tabs[1]).toHaveAttribute("aria-selected", "true");
  expect(tabs[1]).toHaveFocus();
  fireEvent.keyDown(tabs[1], { key: "End" });
  expect(last).toHaveAttribute("aria-selected", "true");
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: "ArrowDown" }); // wraps
  expect(tabs[0]).toHaveFocus();
  fireEvent.keyDown(tabs[0], { key: "ArrowUp" });
  expect(last).toHaveAttribute("aria-selected", "true");
  expect(within(form).queryByRole("tabpanel")).toBeNull();
  expect(screen.getByRole("tabpanel", { name: REVIEW_TAB.label })).toHaveAttribute(
    "aria-labelledby",
    last.getAttribute("id"),
  );
  fireEvent.keyDown(last, { key: "Home" });
  expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  expect(within(form).getByRole("tabpanel")).toHaveAttribute(
    "aria-labelledby",
    tabs[0].getAttribute("id"),
  );
});

test("the URL hash restores both tabs, and a tab click writes it", async () => {
  setup();
  window.history.replaceState(null, "", "/#/plans/1?in=accounts&out=ideas");
  const { view } = await openPage();
  // One group is shown at a time (a link with both params opens the stored group: the inputs).
  // Its selected tab is the `in` one; the `out` tab is only remembered by its results group.
  expect(screen.getByRole("tab", { name: "Savings and accounts" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tab", { name: "Ideas" })).toHaveAttribute("aria-selected", "false");
  expect(screen.getByRole("tab", { name: "Ideas" })).toHaveAttribute("tabindex", "0");
  expect(screen.queryByRole("region", { name: "Lever analysis" })).toBeNull();
  openTab("Ideas");
  expect(screen.getByRole("tab", { name: "Ideas" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("region", { name: "Lever analysis" })).toBeInTheDocument();

  openTab("Heirs");
  openTab("Market risk");
  expect(window.location.hash).toBe("#/plans/1?in=estate&out=montecarlo");

  // Opened again from the plans list (no query): the Results group on its Overview tab.
  view.unmount();
  window.history.replaceState(null, "", "/#/plans/1");
  await openPage({ hidden: true });
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Market risk" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  openTab("Heirs");
  // "Heirs" is both an input tab and a results tab: the input one is the one selected.
  expect(
    within(screen.getByRole("tablist", { name: "Inputs" })).getByRole("tab", { name: "Heirs" }),
  ).toHaveAttribute("aria-selected", "true");
});

test("a link with only ?in= opens the inputs, even when the results were shown last", async () => {
  setup();
  window.localStorage.setItem("rp.navInputs", "0");
  window.history.replaceState(null, "", "/#/plans/1?in=accounts");
  await openPage();
  expect(screen.getByRole("tab", { name: "Savings and accounts" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("?in=spending opens the Spending tab; a stale ?in=assumptions falls back to the household tab", async () => {
  setup();
  window.localStorage.setItem("rp.navInputs", "0");
  window.history.replaceState(null, "", "/#/plans/1?in=spending");
  const first = await openPage();
  expect(screen.getByRole("tab", { name: "Spending" })).toHaveAttribute("aria-selected", "true");
  first.view.unmount();

  setup();
  window.history.replaceState(null, "", "/#/plans/1?in=assumptions");
  const { view } = await openPage();
  expect(screen.getByRole("tab", { name: "You and your household" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.queryByRole("tab", { name: /^Assumptions/ })).toBeNull();
  view.unmount();
});

test("a stored rp.tab.in of spending restores the Spending tab; assumptions falls back to the household tab", async () => {
  for (const [stored, shown] of [
    ["spending", "Spending"],
    ["assumptions", "You and your household"],
  ]) {
    setup();
    window.localStorage.setItem("rp.navInputs", "1");
    window.localStorage.setItem("rp.tab.in", stored);
    window.history.replaceState(null, "", "/#/plans/1?out=overview");
    const { view } = await openPage();
    expect(screen.getByRole("tab", { name: shown })).toHaveAttribute("aria-selected", "true");
    view.unmount();
  }
});

function serverRejects(server: FakeServer) {
  server.run = () =>
    new Response(
      JSON.stringify({
        detail: [
          { loc: ["body", "taxpayer", "birth_date"], msg: "Input should be a valid date" },
          { loc: ["body", "accounts", 0, "balance"], msg: "Input should be a number" },
        ],
      }),
      { status: 422 },
    );
}

test("validation errors show in the issues fly-out, not as badges on the input tabs", async () => {
  serverRejects(setup());
  await openPage();
  await screen.findByRole("alert");
  // The sidebar carries no error text or badge.
  expect(screen.getByRole("tab", { name: "You and your household" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Savings and accounts" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: /\d error/ })).toBeNull();
  // The chip opens a fly-out with one readable row per error, and the count matches the rows.
  const chip = screen.getByRole("button", { name: "2 issues to review, open the first" });
  expect(chip).toHaveTextContent("2 issues");
  fireEvent.click(chip);
  const panel = screen.getByRole("dialog", { name: "Issues" });
  expect(within(panel).getByRole("heading", { name: /Fix these first/ })).toBeInTheDocument();
  const rows = within(panel).getAllByTestId("issue-row");
  expect(rows).toHaveLength(2);
  // Labels as on screen (names, not roles or paths) and plain messages (UX I-S1).
  expect(rows[0]).toHaveTextContent("You › Birth date");
  expect(rows[0]).toHaveTextContent("Enter a date.");
  expect(rows[1]).toHaveTextContent("Joint brokerage › Balance");
  expect(rows[1]).toHaveTextContent("Enter a number.");
  // The panel does not block the page.
  expect(panel).toHaveAttribute("aria-modal", "false");
});

test("Go to field opens the input tab holding the field and focuses it", async () => {
  serverRejects(setup());
  await openPage();
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "2 issues to review, open the first" }));
  const rows = within(screen.getByRole("dialog", { name: "Issues" })).getAllByTestId("issue-row");
  fireEvent.click(within(rows[0]).getByRole("button", { name: "Go to field" }));
  expect(screen.getByRole("tab", { name: "You and your household" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await waitFor(() => expect(screen.getAllByLabelText("Birth date")[0]).toHaveFocus());
});

test("Esc closes the issues fly-out and returns focus to the chip", async () => {
  serverRejects(setup());
  await openPage();
  await screen.findByRole("alert");
  const chip = screen.getByRole("button", { name: "2 issues to review, open the first" });
  fireEvent.click(chip);
  expect(screen.getByRole("dialog", { name: "Issues" })).toBeInTheDocument();
  // Esc works where focus is: the fly-out took it when it opened.
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Issues" })).toBeNull();
  expect(chip).toHaveFocus();
});

test("a field the browser rejects is listed in the fly-out and counted by the chip", async () => {
  setup();
  const { form } = await openPage();
  openTab("Income");
  fireEvent.change(within(form).getAllByLabelText("Claim age (years)")[0], {
    target: { value: "75" },
  });
  expect(screen.queryByRole("tab", { name: /\d error/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /issues? to review, open the first/ }));
  const panel = screen.getByRole("dialog", { name: "Issues" });
  const rows = within(panel).getAllByTestId("issue-row");
  const mine = rows.find((r) => r.textContent?.includes("Claim age (years)"));
  expect(mine).toBeDefined();
  // Count parity: the chip's number is the number of rows listed.
  expect(screen.getByRole("button", { name: /open the first/ })).toHaveTextContent(
    `${rows.length} issue`,
  );
});

test("with nothing wrong the fly-out says so and links to the recommendations", async () => {
  const server = setup();
  server.run = () =>
    new Response(
      JSON.stringify({
        ...RESULT,
        summary: {
          ...RESULT.summary,
          shortfall_years: [],
          near_cliff_years: [],
          over_aca_cliff_years: [],
        },
        rows: RESULT.rows.map((r) => ({ ...r, penalties: [], unknown_costs: [] })),
      }),
    );
  await openPage();
  fireEvent.click(await screen.findByRole("button", { name: "No issues, open recommendations" }));
  const panel = screen.getByRole("dialog", { name: "Issues" });
  expect(within(panel).getByText("✓ No issues")).toBeInTheDocument();
  expect(within(panel).queryAllByTestId("issue-row")).toHaveLength(0);
  fireEvent.click(within(panel).getByRole("button", { name: "Open recommendations" }));
  expect(screen.queryByRole("dialog", { name: "Issues" })).toBeNull();
});

test("the sidebar shows one group's panel at a time, remembered across reloads", async () => {
  setup();
  const { view } = await openPage();
  // Both groups are always listed; the inputs are shown first and the strategy bar stays.
  expect(screen.getByRole("tablist", { name: "Inputs" })).toBeInTheDocument();
  expect(screen.getByRole("tablist", { name: "Results" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Strategy bar" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Inputs" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Strategy and results" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Year by year" })).toHaveAttribute(
    "aria-selected",
    "false",
  );

  openTab("Year by year");
  expect(screen.queryByRole("form", { name: "Scenario" })).toBeNull();
  expect(screen.getByRole("region", { name: "Strategy and results" })).toBeVisible();
  // The first heading names the active tab instead of a generic "Strategy and results".
  const results = screen.getByRole("region", { name: "Strategy and results" });
  expect(within(results).getAllByRole("heading", { level: 2 })[0]).toHaveTextContent(
    "Year by year",
  );
  expect(screen.queryByRole("heading", { name: "Strategy and results" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Year by year" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tab", { name: "You and your household" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  // The inputs stay mounted while hidden (their invalid fields are still counted).
  expect(screen.getByRole("form", { name: "Scenario", hidden: true })).toBeInTheDocument();

  view.unmount();
  await openPage({ hidden: true });
  expect(screen.queryByRole("form", { name: "Scenario" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Year by year" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  openTab("You and your household");
  expect(screen.getByRole("form", { name: "Scenario" })).toBeInTheDocument();
});

test("a result group of the sidebar collapses and the whole sidebar folds to a rail", async () => {
  setup();
  await openPage();
  const heading = screen.getByRole("button", { name: "Results" });
  fireEvent.click(heading);
  expect(heading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("tab", { name: "Year by year" })).toBeNull();
  // Only that group: Ideas (Improve) and the household tab (Inputs) stay listed.
  expect(screen.getByRole("tab", { name: "Ideas" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "You and your household" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  expect(screen.getByRole("navigation", { name: "Plan navigation" })).toHaveClass("rail");
});

test("Skip to content moves focus to the main column without touching the URL hash", async () => {
  setup();
  window.history.replaceState(null, "", "/#/plans/1?in=accounts&out=ideas");
  await openPage();
  const skip = screen.getByRole("button", { name: "Skip to content" });
  fireEvent.click(skip);
  expect(document.getElementById("main-content")).toHaveFocus();
  expect(window.location.hash).toBe("#/plans/1?in=accounts&out=ideas");
});

test("the overview header stays on every plan page and shows the live result", async () => {
  setup();
  await openPage();
  const header = screen.getByRole("region", { name: "Plan overview" });
  // The projection runs when the page opens, so the header fills without a click.
  await waitFor(() =>
    expect(
      within(header).getByLabelText(/^Lifetime income tax \(federal \+ state\), nominal dollars/),
    ).toHaveTextContent("$"),
  );
  // Same header on the inputs and on every results tab (it is not part of a panel).
  for (const label of ["You and your household", "Taxes and cliffs", "Ideas"]) {
    openTab(label);
    expect(screen.getByRole("region", { name: "Plan overview" })).toBeVisible();
  }
  fireEvent.click(screen.getByLabelText(/Real \(start-year/));
  expect(within(header).getByLabelText(/Ending balance, real/)).toBeInTheDocument();
});

test("narrow screens: the Menu button in the header opens the navigation drawer", async () => {
  setup();
  await openPage();
  const menu = screen.getByRole("button", { name: "Menu" });
  const nav = document.getElementById("shell-nav")!;
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(nav).not.toHaveClass("open");
  fireEvent.click(menu);
  expect(menu).toHaveAttribute("aria-expanded", "true");
  expect(nav).toHaveClass("open");
  // Picking an item closes the drawer.
  openTab("Taxes and cliffs");
  expect(nav).not.toHaveClass("open");
});

// --- collapsible locations and mortgage ---------------------------------------------------------

const PLACES: Scenario = {
  ...SAMPLE,
  end_year: 2045,
  locations: [MCCALL, STUTTGART],
  location_timeline: [
    { location_id: MCCALL.id, start_year: 2026 },
    {
      location_id: STUTTGART.id,
      start_year: 2035,
      feie: { taxpayer: { claim_feie: true, test: "physical_presence" } },
    },
  ],
  mortgage: {
    balance: "300000.00",
    annual_rate: "0.065",
    monthly_payment: "2275.00",
    remaining_months: 240,
    policy: "keep",
  },
};

function Sections() {
  const [s, setS] = useState(PLACES);
  return (
    <>
      <LocationsSection scenario={s} onChange={setS} />
      <MortgageSection scenario={s} onChange={setS} />
    </>
  );
}

test("locations, each profile and the mortgage collapse to a summary and remember it", () => {
  fakeServer();
  const first = wrap(<Sections />);
  // L-S2: the place and its country by name, not "(DE, EUR)".
  const stuttgart = screen.getByRole("button", { name: "Stuttgart (copy), Germany" });
  expect(stuttgart).toHaveAttribute("aria-expanded", "true");
  expect(screen.queryByTestId(`summary-location.${STUTTGART.id}`)).toBeNull();
  fireEvent.click(stuttgart);
  expect(stuttgart).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId(`summary-location.${STUTTGART.id}`)).toHaveTextContent(
    "Used by: the 2035 move (2035 onward) · FEIE on",
  );
  // The other place stays open.
  expect(screen.getByRole("button", { name: /^McCall/ })).toHaveAttribute("aria-expanded", "true");

  const mortgage = screen.getByRole("button", { name: "Mortgage" });
  fireEvent.click(mortgage);
  expect(screen.queryByLabelText("Balance owed")).toBeNull();
  expect(screen.getByTestId("summary-mortgage")).toHaveTextContent(
    "$300,000 at 6.50%, 240 months left, Keep",
  );

  const all = screen.getByRole("button", { name: "Where you live" });
  fireEvent.click(all);
  expect(screen.queryByRole("button", { name: "Add a move" })).toBeNull();
  expect(screen.getByTestId("summary-locations")).toHaveTextContent(
    "2 places; McCall, Idaho from 2026, then Stuttgart (copy) from 2035",
  );

  // Reload: the collapsed state is remembered.
  first.unmount();
  wrap(<Sections />);
  expect(screen.getByRole("button", { name: "Where you live" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getByRole("button", { name: "Mortgage" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Where you live" }));
  expect(screen.getByRole("button", { name: "Stuttgart (copy), Germany" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Mortgage" }));
  expect(screen.getByLabelText("Balance owed")).toHaveValue(300000);
});

// --- output tabs ----------------------------------------------------------------------------------

/** A landmark that only the given output tab shows. */
const ONLY_IN: Record<string, { role: "region" | "figure" | "group"; name: RegExp | string }> = {
  overview: { role: "region", name: "Overview" },
  projection: { role: "region", name: "Results" },
  strategy: { role: "group", name: "Strategy" },
  taxes: { role: "figure", name: /Taxable income and MAGI against bracket and cliff/ },
  roth: { role: "region", name: "Roth conversion optimizer" },
  ideas: { role: "region", name: "Lever analysis" },
  compare: { role: "region", name: "Compare strategies" },
  montecarlo: { role: "region", name: "Monte Carlo" },
  inheritance: { role: "region", name: "Inheritance" },
};

test("each output panel shows only in its own tab", async () => {
  setup();
  await openPage();
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  const groups = ["Results", "Explore", "Improve"].map((name) =>
    screen.getByRole("tablist", { name }),
  );
  expect(groups.flatMap((g) => within(g).getAllByRole("tab"))).toHaveLength(OUTPUT_TABS.length);
  for (const tab of OUTPUT_TABS) {
    openResultsTab(tab.label);
    for (const [id, q] of Object.entries(ONLY_IN)) {
      const found = screen.queryAllByRole(q.role, { name: q.name });
      if (id === tab.id) expect(found.length, `${id} on its tab`).toBeGreaterThan(0);
      else expect(found, `${id} hidden on ${tab.id}`).toHaveLength(0);
    }
  }
});

/** The first piece of content in a panel, in document order: text, a control, a table or a chart. */
const FIRST_CONTENT = "p, h3, h4, table, form, fieldset, button, input, select, figure, svg";

test("every results page opens with its answer, above any form or table", async () => {
  setup();
  await openPage();
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  for (const tab of OUTPUT_TABS) {
    openResultsTab(tab.label);
    const panel = document.getElementById(`output-panel-${tab.id}`)!;
    const first = await waitFor(() => {
      const el = panel.querySelector(FIRST_CONTENT);
      expect(el, tab.id).not.toBeNull();
      return el!;
    });
    const answer = tab.id === "overview" ? first.closest(".ov-summary") : first;
    expect(answer?.matches(".page-answer, .ov-summary"), `${tab.id}: ${first.outerHTML}`).toBe(
      true,
    );
    expect(first.textContent?.trim().length, tab.id).toBeGreaterThan(20);
  }
});

test("no results panel repeats the page heading", async () => {
  setup();
  await openPage();
  await screen.findAllByRole("tab", { name: "Heirs" });
  const norm = (s: string | null) =>
    (s ?? "")
      .toLowerCase()
      .replace(/[^a-z ]/g, "")
      .trim();
  for (const id of ["inheritance", "ideas", "history", "montecarlo", "compare", "roth"]) {
    // History opens from the toolbar (P-S9).
    const label =
      id === "history" ? "Version history" : OUTPUT_TABS.find((t) => t.id === id)!.label;
    if (id === "history") openHistory();
    else openResultsTab(label);
    const page = norm(screen.getByRole("heading", { level: 2, name: label }).textContent);
    const panel = document.getElementById(`output-panel-${id}`)!;
    await waitFor(() => expect(panel.childElementCount, id).toBeGreaterThan(0));
    // A one-word page name ("Compare") may start a section heading ("Compare two strategies");
    // a longer one ("Version history") must not be repeated inside one.
    const repeats = (a: string, b: string) => a.includes(b) && b.includes(" ");
    for (const h of panel.querySelectorAll("h3, h4")) {
      const text = norm(h.textContent);
      if (!text) continue;
      expect(text === page || repeats(text, page) || repeats(page, text), `${id}: "${text}"`).toBe(
        false,
      );
    }
  }
});

test("switching tabs keeps results and does not run anything again", async () => {
  const server = setup();
  await openPage();
  await waitFor(() => expect(calls(server, "/api/plans/1/versions/1/run", "POST")).toHaveLength(1));
  openTab("Ideas");
  fireEvent.click(screen.getByRole("button", { name: "Analyze levers" }));
  expect(await screen.findByTestId("lever-recommendation")).toBeInTheDocument();

  openTab("Year by year");
  expect(screen.getByTestId("lever-recommendation")).not.toBeVisible(); // hidden with its tab
  expect(screen.getByRole("table", { name: /Year-by-year projection/ })).toBeInTheDocument();
  openTab("Ideas");
  expect(screen.getByTestId("lever-recommendation")).toBeVisible();
  openTab("Taxes and cliffs");
  openTab("Year by year");
  expect(calls(server, "/api/plans/1/versions/1/levers", "POST")).toHaveLength(1);
  expect(calls(server, "/api/plans/1/versions/1/run", "POST")).toHaveLength(1);
});

test("a running job shows a spinner on its tab and keeps going while another tab is shown", async () => {
  const server = setup();
  // Hold the job at "running" until the test lets it finish.
  const finished = new Map<number, OptimizerJob>();
  const set = server.jobs.set.bind(server.jobs);
  server.jobs.set = (id, job) => {
    finished.set(id, job);
    return set(id, { ...job, status: "running", result: null });
  };
  await openPage();
  openTab("Roth conversions");
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  expect(await screen.findByRole("tab", { name: /^Roth conversions running/ })).toBeInTheDocument();
  openTab("Year by year");
  expect(screen.getByRole("tab", { name: /^Roth conversions running/ })).toBeVisible();
  // The job finishes while another tab is shown; polling goes on in the background.
  for (const [id, job] of finished) set(id, job);
  await waitFor(() => expect(screen.getByRole("tab", { name: "Roth conversions" })).toBeVisible(), {
    timeout: 3000,
  });
  openTab("Roth conversions");
  expect(screen.getByRole("region", { name: "Optimizer result" })).toBeInTheDocument();
  expect(server.optimizerRequests).toHaveLength(1);
});

// --- strategy bar, headline and pins --------------------------------------------------------------

test("the active strategy is collapsed to its one-line summary, and the choice is remembered", async () => {
  setup();
  const first = await openPage();
  const bar = screen.getByRole("region", { name: "Strategy bar" });
  expect(within(bar).getByTestId("active-strategy")).toHaveTextContent("Simple order");
  const toggle = within(bar).getByRole("button", { name: "Change strategy" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  // Collapsed, but still mounted so its fields stay validated.
  const body = document.getElementById(toggle.getAttribute("aria-controls") as string)!;
  expect(body).toHaveAttribute("hidden");
  expect(
    within(body).getByLabelText("Withdrawal policy", { selector: "select" }),
  ).toBeInTheDocument();
  // No run button here: the projection reruns by itself and the header has the Re-run action.
  expect(within(bar).queryByRole("button", { name: /Run projection|Re-run/ })).toBeNull();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(body).not.toHaveAttribute("hidden");
  expect(within(bar).queryByRole("button", { name: /Run projection|Re-run/ })).toBeNull();

  first.view.unmount();
  await openPage();
  expect(screen.getByRole("button", { name: "Change strategy" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("Start here shows on the Overview tab only and stays mounted through the first edit", async () => {
  setup();
  window.localStorage.setItem("rp.navInputs", "0");
  window.history.replaceState(null, "", "/#/plans/1?out=overview");
  await openPage({ hidden: true });
  expect(screen.getByRole("heading", { name: "Start here" })).toBeInTheDocument();
  openTab("Year by year");
  expect(screen.queryByRole("heading", { name: "Start here" })).toBeNull();
  openTab("Overview");
  expect(screen.getByRole("heading", { name: "Start here" })).toBeInTheDocument();
  // An edit makes the draft dirty: the card stays put (no content jump under the cursor).
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)", { selector: "input" }), {
    target: { value: "91000" },
  });
  await waitFor(() => expect(document.querySelector("button.save.dirty")).not.toBeNull());
  expect(screen.getByRole("heading", { name: "Start here" })).toBeInTheDocument();
  // Navigating away still hides it (F13), and so does dismissing it.
  openTab("Year by year");
  expect(screen.queryByRole("heading", { name: "Start here" })).toBeNull();
  openTab("Overview");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss start here" }));
  expect(screen.queryByRole("heading", { name: "Start here" })).toBeNull();
});

test("the strategy bar changes the strategy and the headline follows it", async () => {
  const server = setup();
  await openPage();
  const bar = screen.getByRole("region", { name: "Strategy bar" });
  expect(within(bar).getByTestId("active-strategy")).toHaveTextContent("Simple order");
  await waitFor(() =>
    expect(within(bar).getByLabelText("Headline metrics")).not.toHaveTextContent(
      "Lifetime federal tax—",
    ),
  );

  fireEvent.change(within(bar).getByLabelText("Withdrawal policy"), {
    target: { value: "pretax_first" },
  });
  fireEvent.change(within(bar).getByLabelText(/SS claim age/), { target: { value: "70" } });
  expect(within(bar).getByTestId("active-strategy")).toHaveTextContent("Pre-tax first");
  expect(within(bar).getByTestId("active-strategy")).toHaveTextContent("SS 70");
  // A strategy change reruns the projection (as unsaved inputs).
  await waitFor(() => expect(calls(server, "/api/projection/run", "POST")).toHaveLength(1));
  const sent = JSON.parse(
    String((calls(server, "/api/projection/run", "POST")[0][1] as RequestInit).body),
  ) as Scenario;
  expect(sent.strategy?.withdrawal.kind).toBe("pretax_first");
  expect(sent.taxpayer.social_security?.claim_age_years).toBe(70);
});

test("pin options for comparison: chips, save-first, and the comparison with winners", async () => {
  const server = setup();
  await openPage();
  await expandStrategyBar();
  const bar = screen.getByRole("region", { name: "Strategy bar" });
  fireEvent.click(within(bar).getByRole("button", { name: "Keep this option to compare" }));
  const chips = await within(bar).findByRole("list", { name: "Pinned options" });
  expect(within(chips).getAllByRole("listitem")).toHaveLength(1);
  expect(chips).toHaveTextContent("v1: Fixed · Simple order");
  // The same saved version cannot be pinned twice.
  expect(within(bar).getByRole("button", { name: "Keep this option to compare" })).toBeDisabled();

  // A changed strategy is saved as a new version, then pinned.
  fireEvent.change(within(bar).getByLabelText("Withdrawal policy"), {
    target: { value: "proportional" },
  });
  expect(within(bar).getByText(/Pinning saves the edits as a new version/)).toBeInTheDocument();
  fireEvent.click(within(bar).getByRole("button", { name: "Keep this option to compare" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  const after = await screen.findByRole("list", { name: "Pinned options" });
  await waitFor(() => expect(within(after).getAllByRole("listitem")).toHaveLength(2));
  expect(after).toHaveTextContent("v2: Fixed · Proportional");
  expect(screen.getByRole("tab", { name: "Compare 2 pinned" })).toBeInTheDocument();

  openTab("Compare");
  fireEvent.click(screen.getByRole("button", { name: "Compare pinned options" }));
  const table = await screen.findByRole("table", { name: "Scenario comparison" });
  expect(server.compareBodies[0]).toEqual({
    items: [
      { plan_id: 1, version: 1 },
      { plan_id: 1, version: 2 },
    ],
    weights: null,
  });
  const tax = within(table).getByRole("row", { name: /Lifetime federal/ });
  expect(tax.querySelectorAll("td.winner")).toHaveLength(1);
  expect(within(tax).getAllByRole("cell")[1]).toHaveClass("winner");

  // Switching away and back does not ask the server again; unpinning drops the chip.
  openTab("Year by year");
  openTab("Compare");
  expect(screen.getByRole("table", { name: "Scenario comparison" })).toBeInTheDocument();
  expect(server.compareBodies).toHaveLength(1);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Unpin version 1" }));
  });
  expect(
    within(screen.getByRole("list", { name: "Pinned options" })).getAllByRole("listitem"),
  ).toHaveLength(1);
});

test("a save keeps the projection that was run on the same inputs", async () => {
  const server = setup();
  const { form } = await openPage();
  setSpending(form, "93000");
  // The edit reruns the projection by itself (debounced); wait for that run.
  await waitFor(() => expect(calls(server, "/api/projection/run", "POST")).toHaveLength(1));
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  expect(await screen.findByText(/All saved · version 2/)).toBeInTheDocument();
  // The editor reopened on version 2 with the result still shown, without running again.
  expect(screen.getByRole("table", { name: /Year-by-year projection/ })).toBeInTheDocument();
  expect(screen.getByLabelText("Headline metrics")).not.toHaveTextContent("Lifetime federal tax—");
  expect(calls(server, "/api/projection/run", "POST")).toHaveLength(1);
});

test("switching a tab scrolls back to the top, under the fixed header", async () => {
  setup();
  const scrollTo = vi.fn();
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  await openPage({ hidden: true });
  scrollTo.mockClear();
  openTab("Year by year");
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
  scrollTo.mockClear();
  openTab("Overview");
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
});

// --- re-run ---------------------------------------------------------------------------------------

test("the header Re-run appears after a failed run, reruns, and goes away when it succeeds", async () => {
  const server = setup();
  const ok = server.run;
  server.run = () => new Response(JSON.stringify({ detail: "engine busy" }), { status: 500 });
  await openPage();
  const header = screen.getByRole("region", { name: "Plan overview" });
  const rerun = await within(header).findByRole("button", { name: "Re-run" });
  server.run = ok;
  fireEvent.click(rerun);
  await waitFor(() => expect(within(header).queryByRole("button", { name: "Re-run" })).toBeNull());
  expect(within(header).getByText("Updated")).toBeInTheDocument();
});

test("the header Re-run shows while an edit's result is outstanding, not on a clean page", async () => {
  setup();
  const { form } = await openPage();
  const header = screen.getByRole("region", { name: "Plan overview" });
  await within(header).findByText("Updated");
  expect(within(header).queryByRole("button", { name: "Re-run" })).toBeNull();
  setSpending(form, "95000"); // the debounced run has not started yet
  expect(within(header).getByRole("button", { name: "Re-run" })).toBeEnabled();
  await waitFor(() => expect(within(header).queryByRole("button", { name: "Re-run" })).toBeNull());
});

// --- landing tab ----------------------------------------------------------------------------------

test("opening a plan from the list lands on Overview, even with stale stored tab and group", async () => {
  setup();
  // What older builds (and a visit to another tab) left in the browser.
  window.localStorage.setItem("rp.tab.out", "projection");
  window.localStorage.setItem("rp.navInputs", "1");
  window.history.replaceState(null, "", "/#/plans/1");
  await openPage({ hidden: true });
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Year by year" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
});

test("?out=projection still wins, and a tab switch keeps the tab in the URL hash", async () => {
  setup();
  window.localStorage.removeItem("rp.navInputs");
  window.history.replaceState(null, "", "/#/plans/1?out=projection");
  const { view } = await openPage({ hidden: true });
  expect(screen.getByRole("tab", { name: "Year by year" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  openTab("Taxes and cliffs");
  expect(window.location.hash).toBe("#/plans/1?out=taxes");
  // A reload keeps the hash, so it keeps the tab.
  view.unmount();
  await openPage({ hidden: true });
  expect(screen.getByRole("tab", { name: "Taxes and cliffs" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

// --- version history ------------------------------------------------------------------------------

test("Version history opens from the toolbar, even from the inputs, and only there", async () => {
  setup();
  await openPage();
  // Not a sidebar tab (P-S9): the toolbar's History button opens it.
  expect(screen.queryByRole("tab", { name: /history/i })).toBeNull();
  // Not at the bottom of every page: nothing until it is opened.
  expect(screen.queryByRole("table", { name: "Versions", hidden: true })).toBeNull();
  openHistory();
  expect(screen.getByRole("table", { name: "Versions" })).toBeVisible();
  expect(screen.queryByRole("form", { name: "Scenario" })).toBeNull();
  expect(window.location.hash).toContain("out=history");
  // Kept mounted but hidden once another tab is shown.
  openTab("Overview");
  expect(screen.getByRole("table", { name: "Versions", hidden: true })).not.toBeVisible();
});

test("nothing follows the shell on the page, so the sticky navigation spans the whole page", async () => {
  setup();
  const { view } = await openPage();
  openHistory();
  const shell = view.container.querySelector(".shell")!;
  expect(shell.querySelector(".history")).not.toBeNull();
  // The navigation is sticky inside .shell: any page content after it would scroll the nav away.
  expect(shell.nextElementSibling).toBeNull();
  const rule = (sel: string) =>
    new RegExp(`(?:^|\\n)${sel.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  expect(rule(".shell")).toMatch(/align-items: flex-start/);
  expect(rule(".shell-nav")).toMatch(/position: sticky/);
  expect(rule(".shell-nav")).toMatch(/top: var\(--overview-h\)/);
  expect(rule(".shell-nav")).toMatch(/height: calc\(100vh - var\(--overview-h\)\)/);
  expect(rule(".shell-nav")).toMatch(/overflow-y: auto/);
});

test("?out=history opens version history, its toolbar button pressed", async () => {
  setup();
  window.localStorage.removeItem("rp.navInputs");
  window.history.replaceState(null, "", "/#/plans/1?out=history");
  await openPage({ hidden: true });
  expect(screen.getByRole("button", { name: "History" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("table", { name: "Versions" })).toBeVisible();
});

test("a server error on a spending path counts as an issue and opens the Spending tab", async () => {
  const server = setup();
  server.run = () =>
    new Response(
      JSON.stringify({
        detail: [{ loc: ["body", "spending", "annual"], msg: "Input should be a number" }],
      }),
      { status: 422 },
    );
  window.localStorage.setItem("rp.budgetMarketOpen.1", "0");
  await openPage({ hidden: true });
  await screen.findByRole("alert");
  expect(screen.getByRole("tab", { name: "Spending" })).toHaveAttribute("aria-selected", "false");
  fireEvent.click(screen.getByRole("button", { name: "1 issue to review, open the first" }));
  const panel = screen.getByRole("dialog", { name: "Issues" });
  expect(within(panel).getByTestId("issue-row")).toHaveTextContent("Spending › Yearly spending");
  // "Go to field" opens the Spending tab, which holds the field.
  fireEvent.click(within(panel).getByRole("button", { name: "Go to field" }));
  expect(screen.getByRole("tab", { name: "Spending" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveFocus());
});
