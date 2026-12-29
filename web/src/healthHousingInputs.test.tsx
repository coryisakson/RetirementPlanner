// Major-costs review slice R1-S8: the health and housing inputs and their Plan summary lines.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import HealthCostsFields from "./HealthCosts";
import { MortgageSection } from "./LocationPanel";
import PlanSummary from "./PlanSummary";
import ProjectionPage from "./ProjectionPage";
import ScenarioForm from "./ScenarioForm";
import css from "./styles.css?raw";
import { MCCALL, SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openTab } from "./testServer";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["locations"], []);
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** Taxpayer reaches all three phases; the spouse two (as in HealthCosts.test). */
const LONG: Scenario = { ...SAMPLE, end_year: 2060 };

const HEALTH: Scenario = {
  ...LONG,
  location: {
    ...MCCALL,
    medicaid_expansion: {
      value: true,
      // A long source, as the real Idaho one, without an external origin (the URL guard test).
      source: "official-source-healthandwelfare/services-programs/medicaid-health/expansion",
      verified: "2026-11-30",
    },
  },
  health: {
    coverage: [
      { person: "taxpayer", kind: "employer", start_year: 2026, end_year: 2030 },
      {
        person: "taxpayer",
        kind: "aca",
        start_year: 2031,
        end_year: 2033,
        slcsp_annual: "11000.00",
      },
      {
        person: "spouse",
        kind: "aca",
        start_year: 2031,
        slcsp_annual: "10000.00",
        premium_annual: "8000.00",
      },
      { person: "taxpayer", kind: "medicare", start_year: 2034 },
      { person: "spouse", kind: "other", start_year: 2040 },
    ],
    prior_magi: {},
    near_cliff_margin: "5000.00",
    costs: [{ person: "taxpayer", age_65_plus: { premium_annual: "2400" } }],
  },
};

function Costs({ initial }: { initial: Scenario }) {
  const [s, setS] = useState(initial);
  return <HealthCostsFields scenario={s} set={(patch) => setS({ ...s, ...patch })} />;
}

// --- H12: blank premiums read "not entered", next to the field -------------------------------------

test("a blank premium box says 'not entered' and carries the counted-as-$0 note; a typed 0 does not", () => {
  wrap(<Costs initial={HEALTH} />);
  const name = SAMPLE.taxpayer.name || "You";
  const box = screen.getByLabelText(`${name}: Other premium: retiree, COBRA or dental (not ACA)`);
  expect(box).toHaveAttribute("placeholder", "not entered");
  const cell = box.closest(".oop-cell") as HTMLElement;
  expect(within(cell).getByText("Not entered, counted as $0.")).toBeInTheDocument();
  // An entered premium has no note.
  const medigap = screen.getByLabelText(`${name}: Medigap and Part D premium`);
  expect(within(medigap.closest(".oop-cell") as HTMLElement).queryByText(/Not entered/)).toBeNull();
  // A typed 0 is an entry: the note goes.
  fireEvent.change(box, { target: { value: "0" } });
  expect(within(cell).queryByText(/Not entered/)).toBeNull();
  fireEvent.change(box, { target: { value: "" } });
  expect(within(cell).getByText("Not entered, counted as $0.")).toBeInTheDocument();
});

test("a phase the person never reaches gets no not-entered note", () => {
  // 2026-2027: the taxpayer is working, the spouse (no wages, 56) is retired before 65.
  wrap(<Costs initial={{ ...HEALTH, end_year: 2027 }} />);
  const notes = screen.queryAllByText("Not entered, counted as $0.");
  expect(notes.map((n) => n.closest(".oop-cell")!.querySelector("input")!.id)).toEqual([
    screen.getByLabelText("You: Employee share of employer premium").id,
    screen.getByLabelText("Your spouse: Other premium: retiree, COBRA or dental (not ACA)").id,
  ]);
});

// --- H11: Health tab layout -------------------------------------------------------------------------

test("Health tab: the Medicaid source is a link, money boxes drop '.00', the Advanced fold spans the row", () => {
  fakeServer();
  function Own() {
    const [s, setS] = useState<Scenario>(HEALTH);
    return <ScenarioForm scenario={s} onChange={setS} />;
  }
  wrap(<Own />);
  openTab("Health and cliffs");
  const panel = document.getElementById("input-panel-health") as HTMLElement;
  const hrefs = within(panel)
    .getAllByRole("link", { name: "Source" })
    .map((a) => a.getAttribute("href"));
  expect(hrefs).toContain(HEALTH.location!.medicaid_expansion.source);
  expect(panel.textContent).not.toContain("official-source-healthandwelfare");
  expect(panel.textContent).toContain("verified 2026-11-30");
  const benchmarks = within(panel).getAllByLabelText(
    /Benchmark SLCSP premium/,
  ) as HTMLInputElement[];
  expect(benchmarks.map((b) => b.value)).toEqual(["11000", "10000"]);
  const margin = within(panel).getByLabelText(/Near-cliff warning margin/) as HTMLInputElement;
  expect(margin.value).toBe("5000");
  // The fold is a full-width row below the two columns, not a third column of its own.
  expect(css).toMatch(/\.tab-grid > \.advanced[^{]*\{[^}]*grid-column: 1 \/ -1/);
  // Two columns that share the width: no empty third track beside them.
  expect(css).toMatch(/#input-panel-health > \.tab-grid\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
});

// --- Plan summary (criterion 12) --------------------------------------------------------------------

test("Plan summary: coverage names as on the Health tab, the benchmark when the premium is blank", () => {
  render(<PlanSummary scenario={HEALTH} onOpenInput={() => {}} />);
  const table = screen.getByRole("table", { name: "Health coverage" });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.map((r) => within(r).getAllByRole("cell")[1].textContent)).toEqual([
    "Employer plan",
    "ACA marketplace",
    "ACA marketplace",
    "Medicare",
    "Other / none",
  ]);
  expect(rows[1]).toHaveTextContent("$11,000 (benchmark)");
  expect(rows[2]).toHaveTextContent("$8,000");
  expect(rows[2]).not.toHaveTextContent("benchmark");
  expect(rows[3]).toHaveTextContent("Part B and IRMAA calculated");
  expect(table.textContent).not.toMatch(/\baca\b|\bemployer\b/);
});

test("Plan summary lists the other premiums per person and phase, blanks as not entered", () => {
  render(<PlanSummary scenario={HEALTH} onOpenInput={() => {}} />);
  const table = screen.getByRole("table", { name: "Other premiums" });
  const name = SAMPLE.taxpayer.name || "You";
  // "You" is a prefix of "Your spouse": match the whole word.
  const medigap = within(table).getByRole("row", {
    name: new RegExp(`^${name}\\b.*65 and over`),
  });
  expect(medigap).toHaveTextContent("Medigap and Part D");
  expect(medigap).toHaveTextContent("$2,400");
  const retiree = within(table).getByRole("row", {
    name: new RegExp(`^${name}\\b.*Retired before 65`),
  });
  expect(retiree).toHaveTextContent("not entered (counted as $0)");
});

// --- Ho8: Housing tab guidance ----------------------------------------------------------------------

test("Housing tab says what it charges and where insurance, HOA and upkeep go; one button style", () => {
  wrap(<MortgageSection scenario={{ ...SAMPLE, locations: [MCCALL] }} onChange={() => {}} />);
  const note = screen.getByTestId("housing-guide");
  expect(note).toHaveTextContent(
    "What the planner charges here: mortgage payments, escrow, and property tax on your home and other properties.",
  );
  expect(note).toHaveTextContent(
    "Insurance outside escrow, HOA and upkeep are not modelled: put them in your yearly spending.",
  );
  for (const label of ["Add a mortgage", "Add a home", "Add a property"])
    expect(screen.getByRole("button", { name: label })).toHaveClass("secondary");
});

test("phone: the fold triangle keeps a space before its title", () => {
  expect(css).toMatch(/\.collapsible-head button\.link\s*\{[^}]*gap:/);
});

test("the input page heading names the open tab, not the generic 'Inputs'", async () => {
  legacyLanding();
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Mortgage and housing");
  const region = screen.getByRole("region", { name: "Inputs" });
  expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent(
    /^Mortgage and housing$/,
  );
});
