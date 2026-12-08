import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { FeieYear, ProjectionResult, Scenario } from "./api";
import { FeieResults } from "./FeiePanel";
import { LocationPanel } from "./LocationPanel";
import { MCCALL, RESULT, SAMPLE, STUTTGART } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const PLAN: Scenario = {
  ...SAMPLE,
  taxpayer: { ...SAMPLE.taxpayer, name: "Cory" },
  spouse: { ...SAMPLE.spouse!, name: "Pat" },
  locations: [MCCALL, STUTTGART],
  location_timeline: [
    { location_id: "us-id-mccall", start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2027 },
  ],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.10" } },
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

test("FEIE checkboxes per person on a segment abroad, warning without wages", () => {
  fakeServer();
  let last: Scenario = PLAN;
  wrap(<Harness onScenario={(s) => (last = s)} />);
  // Only the Stuttgart segment (abroad) has the boxes.
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 1, from 2026" }));
  expect(screen.queryByLabelText(/claim foreign earned income exclusion.*segment 1/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 2, from 2027" }));
  fireEvent.click(
    screen.getByLabelText("Cory: claim foreign earned income exclusion (Form 2555), segment 2"),
  );
  expect(last.location_timeline![1].feie).toEqual({ taxpayer: { claim_feie: true } });
  expect(screen.queryByRole("alert")).toBeNull(); // Cory works until 2030
  fireEvent.click(
    screen.getByLabelText("Pat: claim foreign earned income exclusion (Form 2555), segment 2"),
  );
  expect(screen.getByRole("alert").textContent).toMatch(/Pat has no wages.*excludes \$0/);
  fireEvent.click(screen.getByLabelText("Cory: also housing exclusion, segment 2"));
  expect(last.location_timeline![1].feie!.taxpayer!.claim_housing_exclusion).toBe(true);
  fireEvent.change(screen.getByLabelText("Cory: qualifying test, segment 2"), {
    target: { value: "physical_presence" },
  });
  expect(last.location_timeline![1].feie!.taxpayer!.test).toBe("physical_presence");
  expect(screen.getAllByText(/IRC 911\(e\)/).length).toBeGreaterThan(0);
});

const FEIE: FeieYear = {
  people: [
    {
      owner: "taxpayer",
      test: "bona_fide_residence",
      eligible: true,
      qualifying_days: 365,
      days_in_year: 365,
      foreign_earned_income: "120000",
      limit: "132900.00",
      exclusion: "120000.00",
      housing_exclusion: "0",
      housing_deduction: "0",
      total_exclusion: "120000.00",
      ira_compensation_excluded: "120000.00",
      warning: null,
      lines: {},
    },
    {
      owner: "spouse",
      test: "bona_fide_residence",
      eligible: true,
      qualifying_days: 365,
      days_in_year: 365,
      foreign_earned_income: "0",
      limit: "132900.00",
      exclusion: "0",
      housing_exclusion: "0",
      housing_deduction: "0",
      total_exclusion: "0",
      ira_compensation_excluded: "0",
      warning: "No wages or self-employment income abroad this year: the exclusion is $0.",
      lines: {},
    },
  ],
  excluded: "120000",
  housing_deduction: "0",
  stacking_effect: "3200",
  federal_tax: "6116",
  federal_tax_without: "21940",
  foreign_tax_credit: "0",
  foreign_tax_credit_without: "15000",
  tax_saved: "824",
  notes: [],
};

test("per-year results say what FEIE excludes and the tax with vs without", () => {
  const result: ProjectionResult = {
    ...RESULT,
    rows: [{ ...RESULT.rows[0], feie: FEIE }, RESULT.rows[1]],
  };
  wrap(<FeieResults result={result} names={{ taxpayer: "Cory", spouse: "Pat" }} />);
  expect(screen.getByTestId("feie-excluded-2026").textContent).toBe(
    "FEIE excludes $120,000 this year",
  );
  expect(screen.getByText("$6,116 / $21,940")).toBeTruthy();
  expect(screen.getByText(/Pat: \$0/)).toBeTruthy();
  expect(screen.getByText(/the exclusion is \$0/)).toBeTruthy();
});
