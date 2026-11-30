import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario, YearRow } from "./api";
import { LocationPanel, TimelineComparePanel } from "./LocationPanel";
import LocationsPage, { sourcedLeaves } from "./LocationsPage";
import { MCCALL, RESULT, SAMPLE, SULMONA } from "./testFixtures";
import { fakeServer } from "./testServer";
import YearTable from "./YearTable";

afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const PLAN: Scenario = {
  ...SAMPLE,
  locations: [MCCALL, SULMONA],
  location_timeline: [],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.0957" } },
};

function Harness({ onScenario }: { onScenario: (s: Scenario) => void }) {
  const [s, setS] = useState(PLAN);
  return (
    <LocationPanel
      scenario={s}
      onChange={(next) => {
        setS(next);
        onScenario(next);
      }}
    />
  );
}

test("timeline editor adds segments, ticks the regime checklist and sets the mortgage", () => {
  fakeServer();
  let last: Scenario = PLAN;
  wrap(<Harness onScenario={(s) => (last = s)} />);
  expect(screen.getByText(/No timeline: US location every year/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  fireEvent.change(screen.getByLabelText("Segment 2 location"), {
    target: { value: "it-sulmona" },
  });
  fireEvent.change(screen.getByLabelText("Segment 2 start year"), { target: { value: "2036" } });
  expect(last.location_timeline).toEqual([
    { location_id: "us-id-mccall", start_year: 2026 },
    { location_id: "it-sulmona", start_year: 2036 },
  ]);
  fireEvent.click(screen.getByLabelText("Town population not over 20,000"));
  expect(last.locations![1].special_regime!.checklist[0].ticked).toBe(true);
  expect(screen.getByDisplayValue("1.0957")).toBeTruthy(); // EUR FX assumption
  fireEvent.click(screen.getByRole("button", { name: "Add a mortgage" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Policy" }), {
    target: { value: "payoff" },
  });
  expect(last.mortgage?.policy).toBe("payoff");
  expect(screen.getByText("Payoff year")).toBeTruthy();
});

test("timeline comparison lists results and blocked timelines with the values to fill", async () => {
  fakeServer();
  wrap(<TimelineComparePanel scenario={PLAN} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare timelines" }));
  const table = await screen.findByRole("table");
  expect(within(table).getByText("McCall, Idaho throughout")).toBeTruthy();
  expect(within(table).getByText("$61,000")).toBeTruthy();
  expect(within(table).getByText(/Blocked: location:it-sulmona\.local_tax/)).toBeTruthy();
});

test("location library shows sources, unverified values and assumptions", async () => {
  fakeServer();
  wrap(<LocationsPage />);
  expect(
    await screen.findByText(/1 unverified value\(s\): local_tax.tables\[0\].schedule/),
  ).toBeTruthy();
  expect(screen.getByText(/Assumption: roth_distributions/)).toBeTruthy();
  expect(screen.getAllByText("built-in").length).toBe(2);
  const leaves = sourcedLeaves(MCCALL);
  expect(leaves.map((l) => l.path)).toContain("local_tax.tables[0].schedule");
});

test("year table shows the location and local tax with currency and credit", () => {
  const base = RESULT.rows[0];
  const row: YearRow = {
    ...base,
    location_id: "it-sulmona",
    location_name: "Sulmona, Italy",
    currency: "EUR",
    usd_per_unit: "1.0957",
    regime: "Art. 24-ter TUIR 7% regime",
    local_tax: "8400.00",
    local_tax_local: "7666.33",
    foreign_tax_credit: "8400.00",
    us_tax: "1000.00",
  };
  render(<YearTable rows={[row]} real={false} />);
  expect(screen.getByRole("columnheader", { name: "Local tax" })).toBeTruthy();
  expect(screen.getByText("Sulmona, Italy")).toBeTruthy();
  expect(screen.getByText(/EUR 7,666.33/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Show math for/ }));
  expect(screen.getByText("foreign tax credit (simplified)")).toBeTruthy();
});
