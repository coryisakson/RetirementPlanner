import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario, StrategyPlan, StrategyPreset } from "./api";
import { DEFAULT_STRATEGY } from "./api";
import { CapStrategyCompare } from "./ComparePage";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.restoreAllMocks());

const cap = (pct: number): StrategyPlan => ({
  ...DEFAULT_STRATEGY,
  withdrawal: { kind: "cap_fill", magi_cap_fpl_pct: pct, magi_buffer_usd: 5000 },
});

// Synthetic copies of the catalog's presets.
const PRESETS: StrategyPreset[] = [
  {
    key: "aca_400",
    label: "Stay under the ACA 400% line",
    description: "",
    strategy: cap(400),
    law: {},
  },
  {
    key: "aca_250_csr",
    label: "Stay under the 250% CSR line",
    description: "",
    strategy: cap(250),
    law: { aca_cost_sharing: true },
  },
];

function renderCompare() {
  const server = fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CapStrategyCompare scenario={SAMPLE} presets={PRESETS} />
    </QueryClientProvider>,
  );
  return server;
}

test("two chosen strategies go to the compare endpoint and the ACA metrics show side by side", async () => {
  const server = renderCompare();
  fireEvent.change(screen.getByLabelText("Strategy A"), {
    target: { value: "aca_400" },
  });
  fireEvent.change(screen.getByLabelText("Strategy B"), {
    target: { value: "aca_250_csr" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Compare ACA income limits" }));
  const table = await screen.findByRole("table", { name: "ACA income limit comparison" });

  const [, init] = server.fetchMock.mock.calls.find(
    ([u]) => String(u) === "/api/strategies/compare",
  )!;
  const sent = JSON.parse(String((init as RequestInit).body)) as {
    scenario: Scenario;
    a: StrategyPlan;
    b: StrategyPlan;
    law_a?: unknown;
    law_b?: { aca_cost_sharing?: boolean };
  };
  expect(sent.a.withdrawal.magi_cap_fpl_pct).toBe(400);
  expect(sent.b.withdrawal.magi_cap_fpl_pct).toBe(250);
  expect(sent.law_b?.aca_cost_sharing).toBe(true);
  expect(sent.law_a).toBeUndefined();
  expect(sent.scenario.law?.aca_cost_sharing).toBeUndefined();
  expect(screen.queryByText(/applied to both sides/)).toBeNull();

  const row = (name: string) => within(table).getByRole("rowheader", { name }).closest("tr")!;
  expect(row("Premium tax credit received (lifetime)")).toHaveTextContent("$10,000$25,000+$15,000");
  expect(row("Credit lost to the subsidy cliff (lifetime)")).toHaveTextContent("$12,036$0");
  expect(row("Years over the subsidy cliff")).toHaveTextContent("2027None");
  expect(row("Years over your cap")).toHaveTextContent("None2028");
  expect(row("Lifetime federal tax")).toHaveTextContent("$250,000$240,000-$10,000");
  expect(row("Ending balance")).toHaveTextContent("$900,000$950,000+$50,000");
  expect(row("Roth conversions while working")).toHaveTextContent("$0$60,000");
  expect(row("Roth conversions while retired")).toHaveTextContent("$0$120,000");
  expect(within(table).getByRole("columnheader", { name: "B: Stay under the 250% CSR line" }));
});

test("the current strategy is a side, and no law flag is added without a preset that needs one", async () => {
  const server = renderCompare();
  fireEvent.change(screen.getByLabelText("Strategy B"), { target: { value: "aca_400" } });
  expect(screen.queryByText(/applied to both sides/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Compare ACA income limits" }));
  await screen.findByRole("table", { name: "ACA income limit comparison" });
  const call = server.fetchMock.mock.calls.find(([u]) => String(u) === "/api/strategies/compare")!;
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as {
    scenario: Scenario;
    a: StrategyPlan;
  };
  expect(sent.a).toMatchObject({ withdrawal: { kind: "baseline" } });
  expect(sent.scenario.law?.aca_cost_sharing).toBeUndefined();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Compare ACA income limits" })).toBeEnabled(),
  );
});
