import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { ProjectionResult } from "./api";
import OverviewPage, { type OverviewPageProps } from "./OverviewPage";
import ProjectionPage from "./ProjectionPage";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.restoreAllMocks());

/** A synthetic funded plan: heirs, RMDs and Social Security present, no shortfall. */
const FUNDED: ProjectionResult = {
  ...RESULT,
  rows: RESULT.rows.map((r) => ({
    ...r,
    shortfall: "0.00",
    shortfall_flag: false,
    income: { ...r.income, social_security: "30000.00" },
  })),
  summary: {
    ...RESULT.summary,
    shortfall_years: [],
    near_cliff_years: [],
    over_aca_cliff_years: [],
    first_rmd_year: 2043,
    social_security_start: { taxpayer: 2035, spouse: null },
    net_to_heirs: "1500000.00",
    net_to_heirs_real: "1100000.00",
    lifetime_cliff_costs: "4200",
  },
};

function props(over: Partial<OverviewPageProps> = {}): OverviewPageProps {
  return {
    result: FUNDED,
    planName: "Synthetic plan",
    real: false,
    onReal: () => {},
    running: false,
    error: null,
    onRun: () => {},
    accounts: SAMPLE.accounts,
    owners: { taxpayer: "Pat", spouse: "Sam" },
    issueCount: 0,
    onOpenIssues: () => {},
    onOpenTab: () => {},
    onOpenInput: () => {},
    ...over,
  };
}

function view(p: OverviewPageProps) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <OverviewPage {...p} />
    </QueryClientProvider>,
  );
}

test("renders the KPI numbers from the result summary, each with a full name and units", () => {
  view(props());
  const card = (name: string) => screen.getByRole("group", { name });
  expect(card("Net to heirs, nominal dollars")).toHaveTextContent("$1,500,000");
  expect(card("Ending balance, nominal dollars")).toHaveTextContent("$420,500");
  expect(card("Lifetime income tax (federal + state), nominal dollars")).toHaveTextContent(
    "$24,580",
  );
  expect(card("Social Security start and total, nominal dollars")).toHaveTextContent("Pat 2035");
  expect(card("Social Security start and total, nominal dollars")).toHaveTextContent("$60,000");
  expect(card("First RMD year")).toHaveTextContent("2043");
  expect(screen.getByLabelText("Net to heirs, nominal dollars")).toHaveAttribute(
    "title",
    "Net to heirs, nominal dollars",
  );
});

test("Ending balance is not repeated when it equals Net to heirs; the tile says so", () => {
  const same: ProjectionResult = {
    ...FUNDED,
    summary: { ...FUNDED.summary, net_to_heirs: "420500.00", ending_balance: "420500.00" },
    rows: RESULT.rows,
  };
  view(props({ result: same }));
  expect(screen.queryByRole("group", { name: /^Ending balance/ })).toBeNull();
  expect(screen.getByRole("group", { name: "Net to heirs, nominal dollars" })).toHaveTextContent(
    "Net to heirs (= ending balance)",
  );
});

test("the hero row holds Net to heirs and Lifetime income tax; the rest sit under subheads", () => {
  view(props());
  const hero = document.querySelector(".kpi-hero") as HTMLElement;
  expect(hero.querySelectorAll(".kpi")).toHaveLength(2);
  expect(hero).toHaveTextContent("Lifetime income tax (federal + state)");
  expect(screen.queryByRole("group", { name: "Cliffs" })).toBeNull(); // now in the cost card
  expect(screen.queryByRole("group", { name: "Timing" })).toBeNull(); // now one Milestones line
  const milestones = screen.getByRole("list", { name: "Milestones" });
  expect(milestones).toHaveTextContent(
    "Social Security starts Pat 2035, $60,000 in all (nominal $)",
  );
  expect(milestones).toHaveTextContent("First required withdrawal (RMD): 2043");
  expect(milestones.querySelector(".kpi")).toBeNull();
});

test("real dollars switch the figures and the unit names", () => {
  view(props({ real: true }));
  expect(screen.getByRole("group", { name: "Net to heirs, real dollars" })).toHaveTextContent(
    "$1,100,000",
  );
  expect(screen.getByRole("group", { name: "Ending balance, real dollars" })).toHaveTextContent(
    "$410,244",
  );
});

test("the real toggle on the page calls the shared setter", () => {
  const onReal = vi.fn();
  view(props({ onReal }));
  fireEvent.click(screen.getByRole("button", { name: "Show real dollars" }));
  expect(onReal).toHaveBeenCalledWith(true);
});

test("a card whose datum is absent is omitted", () => {
  const bare: ProjectionResult = {
    ...FUNDED,
    summary: {
      ...FUNDED.summary,
      first_rmd_year: null,
      social_security_start: { taxpayer: null, spouse: null },
      net_to_heirs: null,
      net_to_heirs_real: null,
    },
    rows: RESULT.rows,
  };
  view(props({ result: bare }));
  expect(screen.queryByRole("group", { name: "First RMD year" })).toBeNull();
  expect(screen.queryByRole("group", { name: /^Social Security/ })).toBeNull();
  expect(screen.queryByRole("group", { name: /^Net to heirs/ })).toBeNull();
  expect(screen.getByRole("group", { name: /^Ending balance/ })).toBeInTheDocument();
});

test("funded plan: green banner, no second copy of the plan name; no issues says so", () => {
  view(props());
  const banner = screen.getByRole("status", { name: "Funded state" });
  expect(banner).toHaveTextContent("Funded through 2027");
  expect(banner).toHaveClass("good");
  // The plan name is the page title (toolbar); the Overview does not repeat it.
  expect(screen.queryByRole("heading", { name: "Synthetic plan" })).toBeNull();
  expect(screen.getByText("✓ No issues found")).toBeInTheDocument();
});

test("shortfall: red banner with the last funded year and the amount; not again in issues", () => {
  view(props({ result: RESULT }));
  const banner = screen.getByRole("status", { name: "Funded state" });
  expect(banner).toHaveTextContent("Money lasts to 2026; short $1,000 (nominal $) in 2027.");
  expect(banner).toHaveClass("bad");
  const issues = screen.getByRole("list", { name: "Top issues" });
  expect(issues).not.toHaveTextContent(/short/i);
});

test("top issues: at most three, validation first, each links to its tab", () => {
  const onOpenTab = vi.fn();
  const onOpenIssues = vi.fn();
  const result: ProjectionResult = {
    ...RESULT,
    rows: RESULT.rows.map((r) => ({ ...r, unknown_costs: ["home_tax"] })),
    summary: { ...RESULT.summary, irmaa_missing_lookback_years: [2027] },
  };
  view(props({ result, issueCount: 2, onOpenTab, onOpenIssues }));
  const list = screen.getByRole("list", { name: "Top issues" });
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(items[0]).toHaveTextContent("2 input issues");
  fireEvent.click(within(items[0]).getByRole("button", { name: /Open/ }));
  expect(onOpenIssues).toHaveBeenCalled();
  expect(items[1]).toHaveTextContent("Over the ACA subsidy cliff in 2027");
  fireEvent.click(within(items[1]).getByRole("button", { name: /Open/ }));
  expect(onOpenTab).toHaveBeenCalledWith("cliffs");
});

test("leftover income: one line; how to invest it opens under it", () => {
  const onOpenTab = vi.fn();
  const result: ProjectionResult = {
    ...FUNDED,
    rows: FUNDED.rows.map((r) => ({ ...r, leftover_spent: "2000.00", surplus_spent: "0.00" })),
  };
  view(props({ result, onOpenTab }));
  const note = screen.getByLabelText("Where leftover income goes");
  expect(note.querySelectorAll("p")).toHaveLength(1);
  expect(note).toHaveTextContent(
    "Income left over is spent, not invested: about $2,000 a year while working.",
  );
  const how = within(note).getByRole("button", { name: "How to invest it" });
  fireEvent.click(how);
  expect(how).toHaveAttribute("aria-expanded", "true");
  expect(note).toHaveTextContent("enter a yearly contribution on an account");
  fireEvent.click(within(note).getByRole("button", { name: "By year" }));
  expect(onOpenTab).toHaveBeenCalledWith("projection");
});

test("a Details link opens the relevant tab", () => {
  const onOpenTab = vi.fn();
  const onOpenInput = vi.fn();
  view(props({ onOpenTab, onOpenInput }));
  const heirs = screen.getByRole("group", { name: "Net to heirs, nominal dollars" });
  fireEvent.click(within(heirs).getByRole("button", { name: /Details/ }));
  expect(onOpenTab).toHaveBeenLastCalledWith("inheritance");
  const ss = screen.getByRole("group", {
    name: "Social Security start and total, nominal dollars",
  });
  fireEvent.click(within(ss).getByRole("button", { name: /Details/ }));
  expect(onOpenInput).toHaveBeenLastCalledWith("income");
});

test("the balance chart is shown and the how-calculated panel is plain text", () => {
  view(props());
  expect(screen.getByRole("figure", { name: /End-of-year balances/ })).toBeInTheDocument();
  const panel = screen.getByText("How these numbers are calculated").closest("details")!;
  expect(panel).not.toHaveAttribute("open");
  expect(panel.querySelectorAll("p, li").length).toBeGreaterThanOrEqual(4);
  expect(panel.querySelectorAll("p, li").length).toBeLessThanOrEqual(6);
});

test("no result yet: a calculating message and no cards", () => {
  view(props({ result: null, running: true }));
  expect(screen.getByRole("status")).toHaveTextContent("Calculating the projection...");
  expect(screen.queryByRole("group", { name: /^Ending balance/ })).toBeNull();
});

// --- change versus the saved version ---------------------------------------------------------------

/** The saved version's result: a little less to heirs and ending balance, a little less tax. */
const SAVED: ProjectionResult = {
  ...FUNDED,
  summary: {
    ...FUNDED.summary,
    net_to_heirs: "1400000.00",
    net_to_heirs_real: "1090000.00",
    ending_balance: "400000.00",
    ending_balance_real: "400000.00",
    lifetime_federal_tax: "20000",
  },
};

test("unsaved edits: each delta equals the difference to the saved result", () => {
  view(props({ saved: SAVED }));
  const heirs = screen.getByTestId("delta-net_to_heirs");
  expect(heirs).toHaveTextContent("▲ $100,000"); // 1,500,000 - 1,400,000
  expect(heirs).toHaveClass("good");
  expect(heirs).toHaveAccessibleName("Change versus the saved version: up $100,000");
  const ending = screen.getByTestId("delta-ending_balance");
  expect(ending).toHaveTextContent("▲ $20,500"); // 420,500 - 400,000
  expect(ending).toHaveClass("good");
  // More tax is the unfavourable direction: up, in red.
  const tax = screen.getByTestId("delta-lifetime_income_tax");
  expect(tax).toHaveTextContent("▲ $4,580"); // 24,580 - 20,000
  expect(tax).toHaveClass("bad");
});

test("deltas follow the real/nominal switch and show down arrows in red", () => {
  view(
    props({
      saved: { ...SAVED, summary: { ...SAVED.summary, net_to_heirs_real: "1200000.00" } },
      real: true,
    }),
  );
  const heirs = screen.getByTestId("delta-net_to_heirs");
  expect(heirs).toHaveTextContent("▼ $100,000"); // 1,100,000 - 1,200,000
  expect(heirs).toHaveClass("bad");
});

test("clean inputs (no saved result passed) show no deltas, and an unchanged number none either", () => {
  view(props());
  expect(screen.queryByTestId("delta-net_to_heirs")).toBeNull();
  expect(screen.queryByTestId("delta-lifetime_income_tax")).toBeNull();
  view(props({ saved: FUNDED }));
  expect(screen.queryByTestId("delta-ending_balance")).toBeNull();
});

// --- on the plan page ----------------------------------------------------------------------------

function calls(server: ReturnType<typeof fakeServer>, re: RegExp) {
  return server.fetchMock.mock.calls.filter(([u]) => re.test(String(u)));
}

function openPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
}

test("a plan opens on the Overview, and it reuses the one projection run", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  openPage();
  const tab = await screen.findByRole("tab", { name: "Overview" });
  expect(tab).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByRole("region", { name: "Overview" })).toBeVisible();
  expect(screen.queryByRole("form", { name: "Scenario" })).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Funded state" })).toHaveTextContent(
      /Money lasts to \d{4}; short \$/,
    ),
  );
  // The Overview is the first tab of the Results group.
  const results = within(screen.getByRole("tablist", { name: "Results" })).getAllByRole("tab");
  expect(results[0]).toBe(tab);
  // One run (the saved version), no other projection call.
  expect(calls(server, /\/run$/)).toHaveLength(1);
  expect(calls(server, /\/api\/projection\/run/)).toHaveLength(0);
});

test("a tab in the URL wins over the Overview default; a stored one does not", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  window.localStorage.setItem("rp.tab.out", "cliffs"); // left by an older build: ignored
  window.localStorage.setItem("rp.navInputs", "0");
  window.history.replaceState(null, "", "/#/plans/1?out=levers");
  openPage();
  const levers = await screen.findByRole("tab", { name: "Levers" });
  expect(levers).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "false");
  expect(screen.queryByRole("region", { name: "Overview" })).toBeNull();
});

test("a Details link on the page switches the tab", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  openPage();
  const issues = await screen.findByRole("list", { name: "Top issues" });
  const item = within(issues).getAllByText(/cliff/i)[0].closest("li") as HTMLElement;
  fireEvent.click(within(item).getByRole("button", { name: "Open" }));
  expect(screen.getByRole("tab", { name: "Taxes and cliffs" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

// --- deltas on the plan page -------------------------------------------------------------------

/** The saved version runs as FUNDED; an edited (unsaved) scenario runs as EDITED. */
const EDITED: ProjectionResult = {
  ...FUNDED,
  summary: {
    ...FUNDED.summary,
    lifetime_federal_tax: "30580",
    ending_balance: "400500.00",
    net_to_heirs: "1450000.00",
  },
};

function serve() {
  const server = fakeServer();
  server.addPlan("Our plan");
  server.run = () => new Response(JSON.stringify(FUNDED), { status: 200 });
  const base = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) =>
    String(input) === "/api/projection/run"
      ? new Response(JSON.stringify(EDITED), { status: 200 })
      : base(input, init),
  );
  return server;
}

test("page: an edit shows deltas against the saved version without another saved-version run", async () => {
  const server = serve();
  window.localStorage.setItem("rp.navInputs", "1");
  openPage();
  await screen.findByRole("form", { name: "Scenario" });
  await waitFor(() => expect(calls(server, /\/versions\/1\/run$/)).toHaveLength(1));
  expect(screen.queryByTestId("delta-net_to_heirs")).toBeNull(); // clean: no deltas
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "91000" },
  });
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
  const tax = await screen.findByTestId("delta-lifetime_income_tax");
  expect(tax).toHaveTextContent("▲ $6,000"); // 30,580 - 24,580
  expect(screen.getByTestId("delta-net_to_heirs")).toHaveTextContent("▼ $50,000");
  // The clean run on open was reused as the saved result: still exactly one saved-version run.
  expect(calls(server, /\/versions\/1\/run$/)).toHaveLength(1);
  expect(calls(server, /\/api\/projection\/run/)).toHaveLength(1);
});

test("page: reopening unsaved edits fetches the saved version's result once", async () => {
  const server = serve();
  const plan = server.plans.get(1)!;
  plan.detail.draft = {
    scenario: { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "91000.00" } },
    base_version: 1,
    updated_at: "2026-11-30T12:00:00Z",
  };
  plan.detail.has_draft = true;
  openPage();
  const tax = await screen.findByTestId("delta-lifetime_income_tax");
  expect(tax).toHaveTextContent("▲ $6,000");
  expect(calls(server, /\/versions\/1\/run$/)).toHaveLength(1);
  expect(calls(server, /\/api\/projection\/run/)).toHaveLength(1);
});
