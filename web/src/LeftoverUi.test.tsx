import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Scenario, YearRow } from "./api";
import { leftoverLine } from "./leftoverNote";
import { SpendingFields } from "./ScenarioForm";
import { StrategyHarness } from "./StrategyHarness";
import { MCCALL, RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding } from "./testServer";
import YearTable from "./YearTable";

// Synthetic household only.
let latest: Scenario = SAMPLE;

function Harness({ initial }: { initial: Scenario }) {
  return <StrategyHarness initial={initial} onChange={(s) => (latest = s)} />;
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
  for (const name of ["Extra spent (working)", "Extra spent (retired)", "Reinvested"]) {
    const th = screen.getByRole("columnheader", { name });
    expect(th.getAttribute("title")?.length).toBeGreaterThan(40);
  }
  const working = screen.getByRole("columnheader", { name: "Extra spent (working)" });
  expect(working.title).toContain("yearly contribution");
  expect(working.title).toContain("Leftover spent"); // the help keeps the old name
});

test("the overview line states the amounts and every reinvestment, in one line", () => {
  expect(leftoverLine(rows())).toBe(
    "Income left over is spent, not invested: about $12,000 a year while working, about $5,000 a year after retirement. Reinvested because of your settings: $3,000 of sale proceeds.",
  );
  const none = rows().map((r) => ({
    ...r,
    leftover_spent: "0.00",
    surplus_spent: "0.00",
    reinvested_by_source: {},
  }));
  expect(leftoverLine(none)).toBeNull();
});

test("the spending fields say planned spending is a floor", () => {
  render(<SpendingFields scenario={SAMPLE} set={() => {}} />);
  const note = screen.getByTestId("spending-floor-note");
  expect(note.textContent).toContain("floor");
  expect(note.textContent).toContain("Extra spent (working)");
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
  const card = screen.getByRole("group", { name: "Surplus" });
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
