import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import type { Scenario, YearRow } from "./api";
import { leftoverLines } from "./leftoverNote";
import ScenarioForm, { SpendingFields } from "./ScenarioForm";
import { MCCALL, RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding } from "./testServer";
import YearTable from "./YearTable";

// Synthetic household only.
let latest: Scenario = SAMPLE;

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

beforeEach(legacyLanding);

const rows = (): YearRow[] => [
  {
    ...RESULT.rows[0],
    working: { taxpayer: true },
    leftover_spent: "12000.00",
    surplus_spent: "0.00",
  },
  {
    ...RESULT.rows[1],
    working: { taxpayer: false },
    surplus_spent: "5000.00",
    reinvested: "3000.00",
    reinvested_by_source: { sale_proceeds: "3000.00" },
  },
];

test("the projection table shows leftover spent, surplus spent and reinvested with tooltips", () => {
  render(<YearTable rows={rows()} real={false} />);
  for (const name of ["Leftover spent", "Surplus spent", "Reinvested"]) {
    const th = screen.getByRole("columnheader", { name });
    expect(th.getAttribute("title")?.length).toBeGreaterThan(40);
  }
  expect(screen.getByRole("columnheader", { name: "Leftover spent" }).title).toContain(
    "yearly contribution",
  );
});

test("the overview sentences state the rule, the amounts and every reinvestment", () => {
  const lines = leftoverLines(rows());
  expect(lines[0]).toMatch(/^While working, income left after tax, contributions and planned/);
  expect(lines[0]).toContain("about $12,000 a year");
  expect(lines[0]).toContain("To invest more, enter a yearly contribution on an account.");
  expect(lines[1]).toContain("surplus above spending (about $5,000 a year");
  expect(lines[2]).toBe("Reinvested because of your settings: $3,000 of sale proceeds.");
});

test("the spending fields say planned spending is a floor", () => {
  render(<SpendingFields scenario={SAMPLE} set={() => {}} />);
  const note = screen.getByTestId("spending-floor-note");
  expect(note.textContent).toContain("floor");
  expect(note.textContent).toContain("Leftover spent");
});

test("Reinvest surplus is off by default and offers only brokerage and cash accounts", () => {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const initial: Scenario = {
    ...SAMPLE,
    locations: [MCCALL],
    reinvest_surplus: false,
    reinvest_surplus_to: null,
  };
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  const card = screen.getByRole("group", { name: "Scenario switches" });
  const box = within(card).getByLabelText("Reinvest surplus (years when nobody works)");
  expect((box as HTMLInputElement).checked).toBe(false);
  expect(within(card).queryByLabelText("Reinvest surplus in")).toBeNull();
  fireEvent.click(box);
  expect(latest.reinvest_surplus).toBe(true);
  const target = within(card).getByLabelText("Reinvest surplus in") as HTMLSelectElement;
  const allowed = SAMPLE.accounts
    .filter((a) => ["taxable", "cash"].includes(a.account.kind))
    .map((a) => a.account.id);
  const offered = [...target.options].map((o) => o.value).filter(Boolean);
  expect(offered).toEqual(allowed);
  expect(latest.reinvest_surplus_to).toBe(allowed[0]);
});
