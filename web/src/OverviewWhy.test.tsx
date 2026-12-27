import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test } from "vitest";
import type { ProjectionResult } from "./api";
import OverviewPage, { type OverviewPageProps } from "./OverviewPage";
import { RESULT, SAMPLE } from "./testFixtures";

/** A synthetic funded plan with every KPI present; the last year carries one long trace line. */
const PLAN: ProjectionResult = {
  ...RESULT,
  rows: RESULT.rows.map((r, i) => ({
    ...r,
    shortfall: "0.00",
    shortfall_flag: false,
    income: { ...r.income, social_security: "30000.00" },
    trace:
      i === RESULT.rows.length - 1
        ? [
            {
              step: "estate",
              description: `Estate settled ${"x".repeat(200)}`,
              rules: {},
              lines: {},
            },
            ...r.trace,
          ]
        : r.trace,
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

function view(result: ProjectionResult = PLAN) {
  const p: OverviewPageProps = {
    result,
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
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <OverviewPage {...p} />
    </QueryClientProvider>,
  );
}

const PANEL = { name: "Why this number" };

test("Why? opens one shared panel with the explainer, a source link and the plan's trace", () => {
  view();
  expect(screen.queryByRole("region", PANEL)).toBeNull();
  const btn = screen.getByRole("button", { name: "Why? Net to heirs, nominal dollars" });
  expect(btn).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(btn);
  expect(btn).toHaveAttribute("aria-expanded", "true");
  const panel = screen.getByRole("region", PANEL);
  expect(btn).toHaveAttribute("aria-controls", panel.id);
  expect(within(panel).getByRole("heading", { name: "Net to heirs" })).toBeInTheDocument();
  expect(within(panel).getByRole("link", { name: "Source" })).toHaveAttribute(
    "href",
    expect.stringMatching(/^https:\/\//),
  );
  expect(within(panel).getByText("From your plan:")).toBeInTheDocument();
  const items = within(panel).getAllByRole("listitem");
  expect(items.length).toBeLessThanOrEqual(4);
  expect(items[0]).toHaveTextContent(/^2027 - estate: Estate settled x+…$/);
  expect(items[0].textContent?.length).toBeLessThan(180);
});

test("the Why? panel closes, and another KPI's Why? swaps its content", () => {
  view();
  fireEvent.click(
    screen.getByRole("button", { name: /^Why\? Lifetime income tax \(federal \+ state\)/ }),
  );
  let panel = screen.getByRole("region", PANEL);
  expect(
    within(panel).getByRole("heading", { name: "Lifetime income tax (federal + state)" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Why\? First RMD year/ }));
  panel = screen.getByRole("region", PANEL);
  expect(within(panel).getByRole("heading", { name: "First RMD year" })).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^Why\? Lifetime income tax \(federal \+ state\)/ }),
  ).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("region", PANEL)).toBeNull();
});

test("all five KPIs have a Why? button; with no trace the panel still shows its body", () => {
  view({ ...PLAN, rows: PLAN.rows.map((r) => ({ ...r, trace: [] })) });
  expect(screen.getAllByRole("button", { name: /^Why\? / })).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: /^Why\? Ending balance/ }));
  const panel = screen.getByRole("region", PANEL);
  expect(within(panel).queryByText("From your plan:")).toBeNull();
  expect(panel.textContent?.length).toBeGreaterThan(40);
});
