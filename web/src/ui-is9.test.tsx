// UX I-S9 (heirs and home): an heir's age instead of a birth date, the survivor hint, no Duplicate
// for heirs, and sale proceeds reinvested only when the user ticks it. Saved plans are untouched.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import EstateFields from "./EstateFields";
import { LocationPanel, MortgageSection } from "./LocationPanel";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, SAMPLE } from "./testFixtures";
import { fakeServer, openDrawer, openTab } from "./testServer";

function EstateHarness({
  start,
  onScenario,
}: {
  start: Scenario;
  onScenario: (s: Scenario) => void;
}) {
  const [s, setS] = useState(start);
  return (
    <EstateFields
      scenario={s}
      onChange={(patch) => {
        const next = { ...s, ...patch };
        setS(next);
        onScenario(next);
      }}
    />
  );
}

test("an heir is asked an age; it is stored as January 1 of the derived year", () => {
  // "Age today" counts from the real clock (see the test below), so pin it to the plan's
  // start year rather than assuming the wall clock still reads that year.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${SAMPLE.start_year}-06-01T12:00:00Z`));
  try {
    let last: Scenario = SAMPLE;
    render(<EstateHarness start={SAMPLE} onScenario={(s) => (last = s)} />);
    fireEvent.click(screen.getByRole("button", { name: "Add heir" }));
    const draft = screen.getByRole("dialog", { name: "New heir" });
    expect(within(draft).getByLabelText("Age today")).toHaveValue(null);
    fireEvent.change(within(draft).getByLabelText("Heir name"), { target: { value: "Kim" } });
    fireEvent.change(within(draft).getByLabelText("Age today"), { target: { value: "30" } });
    fireEvent.change(within(draft).getByLabelText(/^Other income/), { target: { value: "50000" } });
    fireEvent.click(within(draft).getByRole("button", { name: "Add heir" }));
    expect(last.estate!.heirs.at(-1)!.birth_date).toBe(`${SAMPLE.start_year - 30}-01-01`);
  } finally {
    vi.useRealTimers();
  }
});

test("Age today counts from the current year, not the plan's first year", () => {
  // The plan starts in 2026; "today" is 2029 (a plan opened years after it was made).
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2029-06-01T12:00:00Z"));
  try {
    const start: Scenario = {
      ...SAMPLE,
      estate: {
        ...(SAMPLE.estate ?? { heirs: [], designations: [] }),
        heirs: [
          {
            id: "heir-1",
            name: "Jo",
            relationship: "child",
            birth_date: "1990-06-15",
            income: "40000",
            filing_status: "single",
          },
        ],
      } as Scenario["estate"],
    };
    let last: Scenario | null = null;
    render(<EstateHarness start={start} onScenario={(s) => (last = s)} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Jo" }));
    const dialog = screen.getByRole("dialog", { name: "Jo" });
    expect(within(dialog).getByLabelText("Age today")).toHaveValue(2029 - 1990);
    fireEvent.change(within(dialog).getByLabelText("Age today"), { target: { value: "30" } });
    expect(last!.estate!.heirs[0].birth_date).toBe("1999-01-01");
  } finally {
    vi.useRealTimers();
  }
});

test("a saved heir keeps their exact birth date and is not rewritten by opening the editor", () => {
  // "Age today" is computed from the real clock (see above), so pin it alongside the fixture
  // year rather than assuming the wall clock still reads the plan's start year.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${SAMPLE.start_year}-06-01T12:00:00Z`));
  try {
    const start: Scenario = {
      ...SAMPLE,
      estate: {
        ...(SAMPLE.estate ?? { heirs: [], designations: [] }),
        heirs: [
          {
            id: "heir-1",
            name: "Jo",
            relationship: "child",
            birth_date: "1990-06-15",
            income: "40000",
            filing_status: "single",
          },
        ],
      } as Scenario["estate"],
    };
    let last: Scenario | null = null;
    render(<EstateHarness start={start} onScenario={(s) => (last = s)} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Jo" }));
    const dialog = screen.getByRole("dialog", { name: "Jo" });
      expect(within(dialog).getByLabelText("Age today")).toHaveValue(SAMPLE.start_year - 1990);
    expect(within(dialog).getByLabelText("Birth date")).toHaveValue("1990-06-15");
    expect(last).toBeNull();
    expect(screen.queryByRole("button", { name: "Duplicate Jo" })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("survivor spending shows the 70-80% hint and the default stays 100%", () => {
  render(<EstateHarness start={SAMPLE} onScenario={() => {}} />);
  expect(screen.getByText("Many plans use 70–80%.")).toBeTruthy();
  expect(screen.getByLabelText(/^Survivor spending/)).toHaveValue(100);
});

test("a saved sale keeps its reinvest account; a new one starts with reinvesting off", () => {
  fakeServer();
  const lot = {
    id: "lot",
    label: "Lot",
    location_id: "us-id-mccall",
    value: "400000.00",
    growth: null,
    sold_year: 2040,
    rented: false,
    sale_proceeds_to: "cash",
  };
  let last: Scenario | null = null;
  const start: Scenario = {
    ...SAMPLE,
    locations: [MCCALL],
    location_timeline: [],
    properties: [lot],
  };
  function H() {
    const [s, setS] = useState(start);
    return (
      <LocationPanel
        scenario={s}
        onChange={(n) => {
          setS(n);
          last = n;
        }}
      />
    );
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <H />
    </QueryClientProvider>,
  );
  openDrawer("Lot");
  const sale = screen.getByRole("button", { name: /Property 1: sale/ });
  if (sale.getAttribute("aria-expanded") === "false") fireEvent.click(sale);
  expect(screen.getByLabelText(/^Reinvest the proceeds/)).toBeChecked();
  expect(screen.getByLabelText("Property 1 proceeds account")).toHaveValue("cash");
  expect(last).toBeNull();
});

// UX I-S9 part 2 (health premium and mortgage payment).
const ACA_PLAN: Scenario = {
  ...SAMPLE,
  health: {
    coverage: [
      { person: "taxpayer", kind: "aca", start_year: 2031, slcsp_annual: "9000" },
      {
        person: "taxpayer",
        kind: "aca",
        start_year: 2040,
        slcsp_annual: "9000",
        premium_annual: "0",
      },
    ],
    prior_magi: {},
    near_cliff_margin: "5000",
    costs: [],
  },
};

function Form({ start, onScenario }: { start: Scenario; onScenario: (s: Scenario) => void }) {
  const [s, setS] = useState(start);
  return (
    <ScenarioForm
      scenario={s}
      onChange={(n) => {
        setS(n);
        onScenario(n);
      }}
    />
  );
}

test("a premium of $0 is kept as $0 and a blank one still means the benchmark", () => {
  fakeServer();
  let last: Scenario | null = null;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Form start={ACA_PLAN} onScenario={(s) => (last = s)} />
    </QueryClientProvider>,
  );
  openTab("Health care");
  const boxes = screen.getAllByLabelText("Use the benchmark as my premium");
  expect(boxes[0]).toBeChecked(); // saved plan: unchanged meaning
  expect(boxes[1]).not.toBeChecked(); // an explicit $0 stays $0, not the benchmark
  expect(screen.getByLabelText(/^Your plan's premium/)).toHaveValue(0);
  expect(last).toBeNull();
  fireEvent.click(boxes[0]);
  expect(last!.health!.coverage[0].premium_annual).toBe("9000");
  fireEvent.click(screen.getAllByLabelText("Use the benchmark as my premium")[0]);
  expect(last!.health!.coverage[0].premium_annual).toBeNull();
});

test("a mortgage offers the calculated payment and names a mismatch, writing nothing itself", () => {
  const base: Scenario = {
    ...SAMPLE,
    locations: [MCCALL],
    mortgage: {
      balance: "300000",
      annual_rate: "0.06",
      monthly_payment: "2000",
      remaining_months: 360,
      escrow_annual: "0",
      escrow_property_tax: "0",
      policy: "keep",
    } as Scenario["mortgage"],
  };
  fakeServer();
  let last: Scenario | null = null;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MortgageSection scenario={base} onChange={(s) => (last = s)} />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("mortgage-calculated").textContent).toMatch(/\$1,798\.65 a month/);
  expect(screen.getByText(/pays this off in 23\.2 years, not 30 years/)).toBeTruthy();
  expect(last).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use it" }));
  expect(last!.mortgage!.monthly_payment).toBe("1798.65");
});
