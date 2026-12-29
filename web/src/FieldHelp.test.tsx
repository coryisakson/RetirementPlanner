import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_ESTATE, type Scenario } from "./api";
import { HELP, HELP_EXEMPT } from "./help";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, SAMPLE, STUTTGART } from "./testFixtures";
import BudgetMarketBar from "./BudgetMarketBar";
import SpendingTab from "./SpendingTab";
import { fakeServer, legacyLanding, openTab, showHelp } from "./testServer";

// Synthetic household only.
function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return <ScenarioForm scenario={scenario} onChange={setScenario} />;
}

function open(initial: Scenario = SAMPLE) {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
}

beforeEach(legacyLanding);

/** Fields inside `scope` with neither a "?" beside them nor an exemption, by label text. */
function unhelped(scope: HTMLElement): string[] {
  const missing: string[] = [];
  for (const label of Array.from(scope.querySelectorAll("label.field, label.check"))) {
    if (!label.querySelector("input, select")) continue;
    const text = (
      label.querySelector(":scope > span")?.textContent ??
      label.textContent ??
      ""
    ).trim();
    if (label.parentElement?.classList.contains("has-help")) continue;
    if (HELP_EXEMPT.includes(text)) continue;
    missing.push(text);
  }
  return missing;
}

test("a field's ? opens with the registry text, for a keyboard user", () => {
  open();
  const tip = showHelp(null, "Filing status");
  expect(tip).toHaveTextContent(HELP["filing_status"].short);
  expect(within(tip).getByRole("link", { name: "Source" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  // The "?" is not part of the field's label: the field is still found by its label text.
  expect(screen.getByLabelText("Filing status")).toBeInTheDocument();
});

test("each of these tabs opens with a How this works note", () => {
  open();
  for (const id of ["household", "accounts", "income"]) {
    const panel = document.getElementById(`input-panel-${id}`) as HTMLElement;
    expect(within(panel).getByText("How this works"), id).toBeInTheDocument();
  }
});

test("household and income fields all have a ? or are exempt", () => {
  open();
  for (const id of ["household", "income"]) {
    const panel = document.getElementById(`input-panel-${id}`) as HTMLElement;
    expect(unhelped(panel), id).toEqual([]);
  }
});

test("every account type's drawer fields have a ? or are exempt", () => {
  open({ ...SAMPLE, accounts: [] });
  openTab("Savings and accounts");
  for (const kind of ["cash", "taxable", "traditional_ira", "roth_ira", "employer_plan", "hsa"]) {
    fireEvent.change(screen.getByLabelText("Add account"), { target: { value: kind } });
    const drawer = screen.getByRole("dialog");
    if (kind === "employer_plan") {
      for (const box of [
        "Plan allows after-tax (non-Roth) contributions",
        "Plan allows in-plan Roth conversion of after-tax money",
        "Plan allows Roth employer contributions",
      ])
        fireEvent.click(within(drawer).getByLabelText(box));
    }
    expect(unhelped(drawer), kind).toEqual([]);
  }
});

const ALL_TABS = ["household", "accounts", "income", "health", "locations", "mortgage", "estate"];

test("every input tab opens with a How this works note", () => {
  open();
  for (const id of ALL_TABS) {
    const panel = document.getElementById(`input-panel-${id}`) as HTMLElement;
    expect(within(panel).getByText("How this works"), id).toBeInTheDocument();
  }
});

test("health and estate fields all have a ? or are exempt", () => {
  open({ ...SAMPLE, estate: { ...DEFAULT_ESTATE } });
  openTab("Health care");
  // A new row of each coverage kind (in its draft) shows every coverage field.
  for (const kind of ["aca", "medicare"]) {
    fireEvent.click(screen.getByRole("button", { name: "Add coverage" }));
    const draft = screen.getByRole("dialog", { name: "New coverage" });
    fireEvent.change(within(draft).getByLabelText("Coverage"), { target: { value: kind } });
    const panel = document.getElementById("input-panel-health") as HTMLElement;
    expect(unhelped(panel), kind).toEqual([]);
    fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
  }
  openTab("Heirs");
  fireEvent.click(screen.getByRole("button", { name: "Add heir" }));
  expect(unhelped(screen.getByRole("dialog")), "heir").toEqual([]);
  const panel = document.getElementById("input-panel-estate") as HTMLElement;
  expect(unhelped(panel), "estate").toEqual([]);
});

test("locations and housing fields all have a ? or are exempt, drawers included", () => {
  const lot = {
    id: "lot",
    label: "Synthetic lot",
    location_id: "us-id-mccall",
    value: "400000.00",
    growth: null,
    sold_year: null,
    rented: false,
  };
  open({
    ...SAMPLE,
    end_year: 2060, // the 2030 move has working years, so its FEIE block shows (L-S3)
    locations: [STUTTGART, MCCALL],
    location_timeline: [
      { start_year: 2026, location_id: "us-id-mccall" },
      { start_year: 2030, location_id: STUTTGART.id },
    ],
    mortgage: {
      balance: "200000.00",
      annual_rate: "0.05",
      monthly_payment: "1500.00",
      remaining_months: 200,
      escrow_annual: "0.00",
      escrow_property_tax: "0.00",
      policy: "payoff",
    },
    home: { value: "500000.00", location_id: "us-id-mccall" },
    properties: [lot],
  });
  openTab("Where you live");
  const loc = document.getElementById("input-panel-locations") as HTMLElement;
  expect(unhelped(loc), "locations").toEqual([]);
  fireEvent.click(within(loc).getByRole("button", { name: /^Move in 2030/ }));
  const seg = screen.getByRole("dialog");
  expect(unhelped(seg), "segment").toEqual([]);
  // The exclusion block shows for a non-US segment: tick its boxes to show every field.
  fireEvent.click(within(seg).getAllByLabelText(/claim foreign earned income exclusion/)[0]);
  fireEvent.click(within(seg).getAllByLabelText(/also housing exclusion/)[0]);
  expect(unhelped(seg), "feie").toEqual([]);
  openTab("Home and property");
  const housing = document.getElementById("input-panel-mortgage") as HTMLElement;
  expect(unhelped(housing), "housing").toEqual([]);
  fireEvent.click(within(housing).getByRole("button", { name: "Edit Synthetic lot" }));
  expect(unhelped(screen.getByRole("dialog")), "property").toEqual([]);
});

test("spending fields in the Spending tab all have a ? or are exempt", () => {
  render(<SpendingTab scenario={SAMPLE} onChange={() => {}} />);
  expect(unhelped(screen.getByRole("group", { name: "Spending" }))).toEqual([]);
});

test("assumptions fields in the Assumptions bar all have a ? or are exempt", () => {
  render(
    <BudgetMarketBar
      planId={1}
      scenario={SAMPLE}
      onChange={() => {}}
      saved={SAMPLE}
      result={null}
      savedResult={null}
      real={false}
    />,
  );
  expect(unhelped(screen.getByRole("region", { name: "Assumptions" }))).toEqual([]);
});
