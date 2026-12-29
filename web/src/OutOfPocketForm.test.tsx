import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import css from "./styles.css?raw";
import { SAMPLE } from "./testFixtures";
import { fakeServer, openTab } from "./testServer";

let latest: Scenario | null = null;

afterEach(() => vi.restoreAllMocks());

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        latest = s;
        setScenario(s);
      }}
    />
  );
}

function open(initial: Scenario) {
  latest = null;
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
}

const COUPLE: Scenario = {
  ...SAMPLE,
  health: {
    coverage: [
      { person: "taxpayer", kind: "aca", start_year: 2031, slcsp_annual: "9000" },
      { person: "spouse", kind: "aca", start_year: 2031, slcsp_annual: "9000" },
    ],
    prior_magi: {},
    near_cliff_margin: "5000",
    costs: [
      { person: "taxpayer", working: { out_of_pocket_annual: "1500" } },
      { person: "spouse", before_65: { out_of_pocket_annual: "700", premium_annual: "300" } },
    ],
  },
};

test("the Health tab holds the coverage card, then out-of-pocket, then premiums, then Advanced", () => {
  open(COUPLE);
  openTab("Health care");
  const order = [
    document.getElementById("health-coverage"),
    document.getElementById("oop-medical"),
    screen.getByRole("heading", { name: "Other premiums" }),
    screen.getByText(/^Advanced: poverty-level size/),
  ];
  for (let i = 1; i < order.length; i++) {
    const before = order[i - 1]!.compareDocumentPosition(order[i]!);
    expect(before & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  // The coverage card's plan premium is named so it cannot be mistaken for the premiums grid.
  expect(
    screen.getAllByLabelText("Your plan's premium, yearly (blank: use benchmark)"),
  ).toHaveLength(2);
});

test("removing the spouse drops their coverage and health costs, which the engine rejects otherwise", () => {
  open(COUPLE);
  openTab("You and your household");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.change(screen.getByLabelText("Filing status"), { target: { value: "single" } });
  expect(ask.mock.calls[0][0]).toMatch(/health rows/); // named in the question first
  expect(latest!.spouse).toBeNull();
  expect(latest!.health!.coverage.map((c) => c.person)).toEqual(["taxpayer"]);
  expect(latest!.health!.costs).toEqual([
    { person: "taxpayer", working: { out_of_pocket_annual: "1500" } },
  ]);
});

test("the out-of-pocket grid stacks into one card per person on phones, after its base rules", () => {
  const base = css.indexOf(".oop-grid {");
  const phone = css.indexOf("@media (max-width: 640px) {\n  .oop-grid {");
  expect(base).toBeGreaterThan(-1);
  expect(phone).toBeGreaterThan(base);
  const block = css.slice(phone, css.indexOf("\n}\n", phone));
  expect(block).toMatch(/\.oop-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  // The full label shows on phones; the phase caption would only repeat it.
  expect(block).toMatch(/\.oop-section \.oop-cell > \.oop-phase \{\s*display: none;/);
  expect(block).toMatch(/\.oop-person \{[^}]*border:/);
});
