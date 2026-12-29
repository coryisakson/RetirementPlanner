import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import PlanSummary from "./PlanSummary";
import ScenarioForm from "./ScenarioForm";
import { HELP } from "./help";
import { RESULT, SAMPLE } from "./testFixtures";
import YearTable from "./YearTable";
import { fakeServer, legacyLanding, openTab } from "./testServer";

// Synthetic holdings only; presets come from the mocked /api/alt-presets.
let latest: Scenario | null = null;

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        latest = s;
        setScenario(s);
      }}
      onIssues={() => {}}
    />
  );
}

function open(initial: Scenario = { ...SAMPLE, accounts: [] }) {
  latest = null;
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  openTab("Accounts and 401(k)s");
}

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

/** Adds a holding through its draft (the value is required), then opens it to edit live. */
async function addHolding() {
  fireEvent.change(screen.getByLabelText("Add account"), { target: { value: "alternative" } });
  const draft = screen.getByRole("dialog", { name: "New account" });
  // The defaults arrive from the API and are stored on the holding.
  await within(draft).findByDisplayValue("0.6");
  fireEvent.change(within(draft).getByLabelText("Current value (your estimate)"), {
    target: { value: "10000" },
  });
  fireEvent.click(within(draft).getByRole("button", { name: "Add account" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit Alternative holding 1" }));
  return screen.getByRole("dialog", { name: "Alternative holding 1" });
}

test("adding an alternative holding prefills every default from the presets endpoint", async () => {
  open();
  const drawer = await addHolding();
  const a = latest!.accounts[0].account;
  expect(a.kind).toBe("alternative");
  expect(a.preset).toBe("gold");
  expect(a.holding_cost).toBe("0.006");
  expect(a.sale_cost).toBe("0.03");
  expect(a.real_return).toBe("0.010");
  expect(a.volatility).toBe("0.16");
  expect(a.tax_class).toBe("collectible");
  expect(latest!.accounts[0].asset_mix).toBeNull();
  expect(within(drawer).getByLabelText("Cost to sell (%)")).toHaveValue(3);
  // No contribution or asset-mix controls on a holding.
  expect(within(drawer).queryByLabelText(/Yearly contribution/)).toBeNull();
  expect(within(drawer).queryByLabelText(/Stocks/)).toBeNull();
});

test("the taxed-as line and the defaults follow the preset", async () => {
  open();
  const drawer = await addHolding();
  expect(within(drawer).getByTestId("taxed-as")).toHaveTextContent(
    "Taxed as: collectible (28% cap)",
  );
  fireEvent.change(within(drawer).getByLabelText("Type of holding"), {
    target: { value: "crypto" },
  });
  expect(within(drawer).getByTestId("taxed-as")).toHaveTextContent(
    "Taxed as: property (normal capital-gains rates)",
  );
  expect(latest!.accounts[0].account).toMatchObject({
    preset: "crypto",
    form: null,
    sale_cost: "0.01",
    volatility: "0.65",
  });
  // The caution for this preset is shown, and no metal form is offered.
  expect(within(drawer).getByRole("note")).toHaveTextContent("Not based on history");
  expect(within(drawer).queryByLabelText("Form")).toBeNull();
});

test("a metals fund form changes its costs, and every default stays editable", async () => {
  open();
  const drawer = await addHolding();
  fireEvent.change(within(drawer).getByLabelText("Form"), { target: { value: "etf" } });
  expect(latest!.accounts[0].account).toMatchObject({
    form: "etf",
    holding_cost: "0.004",
    sale_cost: "0.002",
  });
  fireEvent.change(within(drawer).getByLabelText("Cost to sell (%)"), { target: { value: "5" } });
  expect(latest!.accounts[0].account.sale_cost).toBe("0.05");
  fireEvent.change(within(drawer).getByLabelText("Tax class"), { target: { value: "property" } });
  expect(latest!.accounts[0].account.tax_class).toBe("property");
  expect(within(drawer).getByTestId("taxed-as")).toHaveTextContent("property");
});

test("every field has a help entry and a warning says values are estimates", async () => {
  for (const id of [
    "alt.preset",
    "alt.form",
    "alt.real_return",
    "alt.holding_cost",
    "alt.sale_cost",
    "alt.tax_class",
    "alt.volatility",
  ]) {
    expect(HELP[id]?.short.length).toBeGreaterThan(20);
  }
  open();
  const drawer = await addHolding();
  expect(within(drawer).getByRole("note")).toHaveTextContent(
    "your own estimate, and every default here is an assumption, not a forecast",
  );
  expect(within(drawer).getAllByRole("button", { name: /^Help/ }).length).toBeGreaterThanOrEqual(7);
});

test("a negative value is flagged on the row", async () => {
  open();
  const drawer = await addHolding();
  fireEvent.change(within(drawer).getByLabelText("Current value (your estimate)"), {
    target: { value: "-5" },
  });
  fireEvent.keyDown(drawer, { key: "Escape" });
  expect(screen.getByTitle("A balance is below $0")).toBeInTheDocument();
});

test("the plan summary lists alternative holdings as their own bucket", () => {
  const s: Scenario = {
    ...SAMPLE,
    accounts: [
      ...SAMPLE.accounts,
      {
        account: {
          kind: "alternative",
          id: "gold",
          name: "Gold coins",
          owner: "taxpayer",
          preset: "gold",
          balance: "25000.00",
          cost_basis: "10000.00",
        },
        asset_mix: null,
      },
    ],
  };
  render(<PlanSummary scenario={s} onOpenInput={() => {}} />);
  const row = screen.getByRole("row", { name: /Gold coins/ });
  expect(row).toHaveTextContent("Alternative holdings");
  expect(row).toHaveTextContent("$25,000");
  expect(screen.getByRole("row", { name: /^Alternative holdings/ })).toHaveTextContent("$25,000");
});

test("the projection table has an Alternative holdings column only for plans that have them", () => {
  const plain = render(<YearTable rows={RESULT.rows} real={false} />);
  expect(screen.queryByRole("columnheader", { name: "Alternative holdings" })).toBeNull();
  plain.unmount();
  const rows = RESULT.rows.map((r) => ({
    ...r,
    alternatives: {
      balance_start: "100000.00",
      balance_end: "88000.00",
      sale_proceeds: "17000.00",
      sale_cost: "3000.00",
      gain_collectible: "9000.00",
      gain_property: "0.00",
      tax_attributable: "2520.00",
    },
  }));
  render(<YearTable rows={rows} real={false} />);
  expect(screen.getByRole("columnheader", { name: "Alternative holdings" })).toBeInTheDocument();
  expect(screen.getAllByTitle(/after \$3,000 cost to sell/).length).toBeGreaterThan(0);
});
