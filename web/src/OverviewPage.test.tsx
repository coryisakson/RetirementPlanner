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
  expect(card("Lifetime federal tax, nominal dollars")).toHaveTextContent("$24,580");
  expect(card("Lifetime ACA and IRMAA cliff costs, nominal dollars")).toHaveTextContent("$4,200");
  expect(card("Social Security start and total, nominal dollars")).toHaveTextContent("Pat 2035");
  expect(card("Social Security start and total, nominal dollars")).toHaveTextContent("$60,000");
  expect(card("First RMD year")).toHaveTextContent("2043");
  expect(screen.getByLabelText("Net to heirs, nominal dollars")).toHaveAttribute(
    "title",
    "Net to heirs, nominal dollars",
  );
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

test("funded plan: green banner with the plan name; no issues says so", () => {
  view(props());
  const banner = screen.getByRole("status", { name: "Funded state" });
  expect(banner).toHaveTextContent("Funded through 2027");
  expect(banner).toHaveClass("good");
  expect(screen.getByRole("heading", { name: "Synthetic plan" })).toBeInTheDocument();
  expect(screen.getByText("✓ No issues found")).toBeInTheDocument();
});

test("shortfall: red banner with the count and the first year, and it is an issue", () => {
  view(props({ result: RESULT }));
  const banner = screen.getByRole("status", { name: "Funded state" });
  expect(banner).toHaveTextContent("Shortfall in 1 year, first in 2027");
  expect(banner).toHaveClass("bad");
  const issues = screen.getByRole("list", { name: "Top issues" });
  expect(within(issues).getByText(/Shortfall in 2027/)).toBeInTheDocument();
});

test("top issues: at most three, validation first, each links to its tab", () => {
  const onOpenTab = vi.fn();
  const onOpenIssues = vi.fn();
  view(props({ result: RESULT, issueCount: 2, onOpenTab, onOpenIssues }));
  const list = screen.getByRole("list", { name: "Top issues" });
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(items[0]).toHaveTextContent("2 input issues");
  fireEvent.click(within(items[0]).getByRole("button", { name: /Open/ }));
  expect(onOpenIssues).toHaveBeenCalled();
  fireEvent.click(within(items[1]).getByRole("button", { name: /Open/ }));
  expect(onOpenTab).toHaveBeenCalledWith("projection");
});

test("a Details link opens the relevant tab", () => {
  const onOpenTab = vi.fn();
  const onOpenInput = vi.fn();
  view(props({ onOpenTab, onOpenInput }));
  const heirs = screen.getByRole("group", { name: "Net to heirs, nominal dollars" });
  fireEvent.click(within(heirs).getByRole("button", { name: /Details/ }));
  expect(onOpenTab).toHaveBeenLastCalledWith("inheritance");
  const cliffs = screen.getByRole("group", {
    name: "Lifetime ACA and IRMAA cliff costs, nominal dollars",
  });
  fireEvent.click(within(cliffs).getByRole("button", { name: /Details/ }));
  expect(onOpenTab).toHaveBeenLastCalledWith("cliffs");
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
  expect(screen.getByText(/Calculating/)).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: /^Ending balance/ })).toBeNull();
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
      "Shortfall in 1",
    ),
  );
  // The Overview is the first tab of the Results group.
  const results = within(screen.getByRole("tablist", { name: "Results" })).getAllByRole("tab");
  expect(results[0]).toBe(tab);
  // One run (the saved version), no other projection call.
  expect(calls(server, /\/run$/)).toHaveLength(1);
  expect(calls(server, /\/api\/projection\/run/)).toHaveLength(0);
});

test("a saved tab choice still wins over the Overview default", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  window.localStorage.setItem("rp.tab.out", "levers");
  window.localStorage.setItem("rp.navInputs", "0");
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
  const cliffs = await screen.findByRole("group", {
    name: "Lifetime ACA and IRMAA cliff costs, nominal dollars",
  });
  fireEvent.click(within(cliffs).getByRole("button", { name: /Details/ }));
  expect(screen.getByRole("tab", { name: "Cliffs" })).toHaveAttribute("aria-selected", "true");
});
