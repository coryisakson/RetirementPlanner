import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OptimizerRequest } from "./api";
import ComparePage from "./ComparePage";
import ConversionChart from "./ConversionChart";
import ProjectionPage from "./ProjectionPage";
import SocialSecurityChart from "./SocialSecurityChart";
import { fakeServer, legacyLanding, openTab, CUMULATIVE } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

test("optimizer: constraints go into the request, the schedule shows, apply saves a version", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Roth conversions");
  const panel = await screen.findByRole("region", { name: "Roth conversion optimizer" });
  const form = within(panel).getByRole("group", { name: "Optimizer constraints" });
  const irmaa = within(form).getByLabelText(/Medicare surcharge limit/);
  expect(irmaa).toHaveValue("1");
  // One IRMAA numbering: tier 0 pays nothing, so "under tier 1" is no surcharge at all.
  expect(within(irmaa).getByRole("option", { name: "No Medicare surcharge" })).toHaveValue("1");
  expect(
    within(irmaa).getByRole("option", { name: "Up to Medicare surcharge tier 1" }),
  ).toHaveValue("2");
  fireEvent.change(within(form).getByLabelText(/Max per year/), { target: { value: "60000" } });
  fireEvent.click(within(form).getByLabelText(/Pay the tax from savings/));
  fireEvent.click(within(panel).getByRole("button", { name: "Run optimizer" }));

  const result = await within(panel).findByRole("region", { name: "Optimizer result" });
  const sent = server.optimizerRequests[0] as OptimizerRequest;
  expect(sent.limits).toEqual({ irmaa_tier: 1, max_per_year: "60000", tax_from_taxable: true });
  expect(within(result).getByTestId("optimizer-reason")).toHaveTextContent("Lowest objective");
  expect(result).toHaveTextContent("Best 9a policy under the same constraints");
  expect(result).toHaveTextContent("Re-verified: no year breaks a constraint");

  const before = within(result).getByRole("table", { name: "Before and after" });
  expect(within(before).getByRole("row", { name: /Lifetime federal tax/ })).toHaveTextContent(
    "$260,000$225,000-$35,000",
  );
  const schedule = within(result).getByRole("table", { name: "Conversion schedule" });
  const y2026 = within(schedule).getByRole("row", { name: /^2026/ });
  expect(y2026).toHaveTextContent("bracket_22");
  expect(y2026).toHaveTextContent("$50,000");
  // Show the math for a year: the step's conversion trace with the rule value.
  fireEvent.click(within(y2026).getByRole("button", { name: "Show math" }));
  expect(schedule).toHaveTextContent("irmaa.tiers.individual[1].magi_from");

  fireEvent.click(within(result).getByRole("button", { name: /Apply to plan/ }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  // The old version is unchanged; the new one has the schedule.
  expect(server.plans.get(1)!.scenarios.get(1)!.strategy?.roth_conversion.kind ?? "none").toBe(
    "none",
  );
  expect(server.plans.get(1)!.scenarios.get(2)!.strategy?.roth_conversion.kind).toBe("schedule");
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("version 2"));
  openTab("Withdrawals");
  expect(await screen.findByTestId("conversion-schedule")).toHaveTextContent(
    "2026: $50,000 · 2027: $48,000",
  );
});

test("optimizer needs a saved version", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "91000" },
  });
  openTab("Roth conversions");
  const panel = screen.getByRole("region", { name: "Roth conversion optimizer" });
  expect(panel).toHaveTextContent("Save the plan first");
  expect(within(panel).queryByRole("button", { name: "Run optimizer" })).toBeNull();
});

test("conversion chart: bars with labelled series, or a note when there are none", () => {
  const { container, rerender } = render(
    <ConversionChart
      real={false}
      points={[
        { year: 2026, deflator: "1", conversion: "50000", before: "0" },
        { year: 2027, deflator: "1.025", conversion: "41000", before: "10000" },
      ]}
    />,
  );
  expect(screen.getByRole("figure", { name: "Roth conversions per year" })).toHaveTextContent(
    "nominal dollars); total $91,000, beside the plan as entered",
  );
  rerender(
    <ConversionChart
      real={true}
      points={[{ year: 2027, deflator: "1.025", conversion: "41000" }]}
    />,
  );
  expect(container).toHaveTextContent("start-year dollars); total $40,000");
  rerender(
    <ConversionChart real={false} points={[{ year: 2026, deflator: "1", conversion: "0" }]} />,
  );
  expect(screen.getByTestId("no-conversions")).toBeInTheDocument();
});

test("conversion chart: the cap-room line is explained only when a cap sets it", () => {
  const { rerender } = render(
    <ConversionChart
      real={false}
      points={[
        { year: 2026, deflator: "1", conversion: "30000", room: "12000" },
        { year: 2027, deflator: "1", conversion: "0", room: null },
      ]}
    />,
  );
  const fig = screen.getByRole("figure", { name: "Roth conversions per year" });
  expect(fig).toHaveTextContent("MAGI room still left under your ACA cap after converting");
  rerender(
    <ConversionChart real={false} points={[{ year: 2026, deflator: "1", conversion: "30000" }]} />,
  );
  expect(screen.getByRole("figure", { name: "Roth conversions per year" })).not.toHaveTextContent(
    "ACA cap",
  );
});

test("Social Security chart: one figure per person with the break-even years", () => {
  render(<SocialSecurityChart data={CUMULATIVE} real={false} />);
  const fig = screen.getByRole("figure", { name: /Cumulative Social Security for Cory/ });
  expect(fig).toHaveTextContent("Claiming at 67 passes 62 in 2032.");
  expect(fig).toHaveTextContent("Claiming at 70 passes 62 in 2032.");
});

test("compare page: pick versions, edit weights, compare, export, save weights", async () => {
  const server = fakeServer();
  const a = server.addPlan("Plan A");
  server.addPlan("Plan B");
  server.saveVersion(a.id, server.plans.get(a.id)!.scenarios.get(1)!, "second");
  const created = vi.fn(() => "blob:x");
  URL.createObjectURL = created;
  URL.revokeObjectURL = vi.fn();
  wrap(<ComparePage />);
  const page = screen.getByRole("region", { name: "Compare plans and versions" });
  const plansSel = await within(page).findAllByLabelText(/Scenario \d: plan/);
  await waitFor(() => expect(within(plansSel[0]).getAllByRole("option")).toHaveLength(3));
  fireEvent.change(plansSel[0], { target: { value: "1" } });
  fireEvent.change(plansSel[1], { target: { value: "2" } });
  fireEvent.click(within(page).getByRole("button", { name: "Add a scenario" }));
  const third = within(page).getAllByLabelText(/Scenario \d: plan/)[2];
  fireEvent.change(third, { target: { value: "1" } });
  await waitFor(() => expect(within(page).getAllByLabelText("Version")[2]).toHaveValue("2"));
  fireEvent.change(within(page).getAllByLabelText("Version")[2], { target: { value: "1" } });

  const weights = within(page).getByRole("group", { name: "Score weights" });
  fireEvent.change(within(weights).getByLabelText("Income-cliff effect"), {
    target: { value: "2" },
  });
  fireEvent.click(within(page).getByRole("button", { name: "Compare" }));
  const table = await within(page).findByRole("table", { name: "Scenario comparison" });
  const sent = server.compareBodies[0] as {
    items: { plan_id: number; version: number }[];
    weights: { cliff_costs: string };
  };
  expect(sent.items).toEqual([
    { plan_id: 1, version: 2 },
    { plan_id: 2, version: 1 },
    { plan_id: 1, version: 1 },
  ]);
  expect(sent.weights.cliff_costs).toBe("2");
  const tax = within(table).getByRole("row", { name: /Lifetime federal \+ local tax/ });
  expect(within(tax).getAllByRole("cell")[2]).toHaveTextContent("$80,000 (best)");
  expect(table).toHaveTextContent("overall winner");
  expect(within(table).getByRole("row", { name: /Success rate/ })).toHaveTextContent("—");

  fireEvent.click(within(page).getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(created).toHaveBeenCalled());

  fireEvent.click(within(page).getByRole("button", { name: /Save weights/ }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(3));
  expect(server.plans.get(1)!.scenarios.get(3)!.comparison?.cliff_costs).toBe("2");
});
