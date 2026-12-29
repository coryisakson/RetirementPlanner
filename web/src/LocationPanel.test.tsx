import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { LocationProfile, Scenario, YearRow } from "./api";
import { LocationPanel, TimelineComparePanel } from "./LocationPanel";
import LocationsPage, { sourcedLeaves } from "./LocationsPage";
import { MCCALL, RESULT, SAMPLE, STUTTGART, SULMONA, TIMELINES } from "./testFixtures";
import ScenarioForm from "./ScenarioForm";
import { fakeServer, openDrawer, openTab, showHelp } from "./testServer";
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

function Harness({
  onScenario,
  start = PLAN,
}: {
  onScenario: (s: Scenario) => void;
  start?: Scenario;
}) {
  const [s, setS] = useState(start);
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
  // The fixture has no plan location: with no entry, federal tax only.
  expect(screen.getByText(/No timeline: US federal tax only/)).toBeTruthy();
  // A new entry is a draft: written on "Add this segment" (the fixture's plan ends in 2027).
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  fireEvent.change(screen.getByLabelText("New segment location"), {
    target: { value: "it-sulmona" },
  });
  fireEvent.change(screen.getByLabelText("New segment start year"), { target: { value: "2027" } });
  fireEvent.click(screen.getByRole("button", { name: "Add this segment" }));
  expect(last.location_timeline).toEqual([{ location_id: "it-sulmona", start_year: 2027 }]);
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

test("location sub-headings are h3, not h4 (no skipped heading level)", () => {
  fakeServer();
  wrap(<Harness onScenario={() => {}} />);
  expect(screen.getByRole("heading", { level: 3, name: "Profiles in this plan" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 3, name: "Timeline" })).toBeTruthy();
  expect(screen.queryAllByRole("heading", { level: 4 })).toEqual([]);
});

test("timeline segments are rows; editing a start year re-sorts and the drawer follows it", () => {
  fakeServer();
  const start: Scenario = {
    ...PLAN,
    location_timeline: [
      { location_id: "us-id-mccall", start_year: 2026 },
      { location_id: "it-sulmona", start_year: 2027 },
    ],
  };
  let last: Scenario = start;
  wrap(<Harness start={start} onScenario={(s) => (last = s)} />);
  const table = screen.getByRole("table", { name: "Location timeline" });
  expect(within(table).getAllByRole("row")).toHaveLength(3); // header + 2 segments
  expect(within(table).getByRole("columnheader", { name: "Until year" })).toBeTruthy();
  const years = () => last.location_timeline!.map((s) => s.start_year);
  const [first, second] = years();
  // Segment 1 is reopened and moved after the second one (within the plan's years).
  openDrawer(`Segment 1, from ${first}`);
  fireEvent.change(screen.getByLabelText("Segment 1 start year"), {
    target: { value: String(second + 2) },
  });
  expect(years()).toEqual([second, second + 2]);
  expect(screen.getByRole("dialog", { name: `Segment 2, from ${second + 2}` })).toBeTruthy();
  expect(screen.getByLabelText("Segment 2 start year")).toHaveValue(second + 2);
});

test("timeline comparison lists results and blocked timelines with the values to fill", async () => {
  fakeServer();
  wrap(<TimelineComparePanel scenario={PLAN} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare timelines" }));
  const table = await screen.findByRole("table", { name: "Timeline details" });
  expect(within(table).getByText("McCall, Idaho throughout")).toBeTruthy();
  expect(within(table).getByText("$61,000")).toBeTruthy();
  expect(within(table).getByText(/Blocked: location:it-sulmona\.local_tax/)).toBeTruthy();
});

test("with the property and wealth tax columns a blocked timeline spans every column", async () => {
  fakeServer();
  const served = globalThis.fetch;
  const budget = { ...RESULT.rows[0].budget!, property_tax: "0", wealth_tax: "0" };
  const withBuckets = {
    ...TIMELINES,
    rows: [
      { ...TIMELINES.rows[0], lifetime_budget: { ...budget, health_abroad: "0" } },
      TIMELINES.rows[1],
    ],
  };
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/api/strategies/timelines"
      ? Promise.resolve(new Response(JSON.stringify(withBuckets)))
      : served(url, init),
  );
  wrap(<TimelineComparePanel scenario={PLAN} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare timelines" }));
  const table = await screen.findByRole("table", { name: "Timeline details" });
  const columns = within(table).getAllByRole("columnheader").length;
  const blocked = within(table).getByText(/Blocked:/);
  expect(columns).toBe(11); // timeline + 10 figures, property and wealth tax split
  expect(Number(blocked.getAttribute("colspan"))).toBe(columns - 1);
  vi.unstubAllGlobals();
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

test("library shows user-provided and disputed values and asks for the Messbetrag", async () => {
  fakeServer();
  wrap(<LocationsPage />);
  const section = await screen.findByRole("region", { name: "Stuttgart (copy)" });
  expect(within(section).getByText(/official source says 1.67%/)).toBeTruthy();
  expect(within(section).getByText(/Grundsteuermessbetrag not entered/)).toBeTruthy();
  expect(within(section).getAllByText("user-provided").length).toBe(4);
  expect(within(section).getByText(/Cross-check: Confirmed: Hebesatz 160/)).toBeTruthy();
  fireEvent.click(within(section).getByRole("button", { name: "Edit" }));
  const box = (await screen.findByLabelText("Profile JSON")) as HTMLTextAreaElement;
  expect(screen.getByText(/Blank: the property tax for a home here is unknown/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Stuttgart (copy): Grundsteuermessbetrag"), {
    target: { value: "312.50" },
  });
  fireEvent.click(screen.getByLabelText("Stuttgart (copy): childless household"));
  const edited = JSON.parse(box.value) as LocationProfile;
  expect((edited.asset_taxes as Record<string, unknown>).home_base_amount).toBe("312.50");
  expect(edited.health?.childless).toBe(true);
  expect(screen.queryByText(/Blank: the property tax/)).toBeNull();
  expect(screen.getByText(/Messbetrag x Hebesatz 160%/)).toBeTruthy();
  expect(screen.getByText(/4.2% instead of 3.6% from age 23/)).toBeTruthy();
});

test("plan profile copy edits the Messbetrag", () => {
  fakeServer();
  let last: Scenario = PLAN;
  const plan: Scenario = { ...PLAN, locations: [...PLAN.locations!, STUTTGART] };
  function H() {
    const [s, setS] = useState(plan);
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
  wrap(<H />);
  fireEvent.change(screen.getByLabelText("Stuttgart (copy): Grundsteuermessbetrag"), {
    target: { value: "400" },
  });
  const copy = last.locations!.find((p) => p.id === "de-stuttgart-copy")!;
  expect((copy.asset_taxes as Record<string, unknown>).home_base_amount).toBe("400");
});

test("year table flags an unknown property tax", () => {
  const row: YearRow = {
    ...RESULT.rows[0],
    location_id: "de-stuttgart",
    location_name: "Stuttgart, Germany",
    currency: "EUR",
    unknown_costs: ["home_property: property tax UNKNOWN - enter the Grundsteuermessbetrag"],
  };
  render(<YearTable rows={[row]} real={false} />);
  expect(screen.getByText("cost unknown")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Show math for/ }));
  expect(screen.getByText("NOT COUNTED (unknown)")).toBeTruthy();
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

test("SOFA exemption checkbox shows only for German segments and sets that segment only", () => {
  fakeServer();
  const plan: Scenario = {
    ...PLAN,
    locations: [MCCALL, SULMONA, STUTTGART],
    location_timeline: [
      { location_id: "us-id-mccall", start_year: 2026 },
      { location_id: "de-stuttgart-copy", start_year: 2030 },
      { location_id: "de-stuttgart-copy", start_year: 2035 },
      { location_id: "it-sulmona", start_year: 2040 },
    ],
  };
  let last: Scenario = plan;
  function Own() {
    const [s, setS] = useState(plan);
    return (
      <LocationPanel
        scenario={s}
        onChange={(next) => {
          setS(next);
          last = next;
        }}
      />
    );
  }
  wrap(<Own />);
  // The segment's fields are in its drawer: open each segment in turn.
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 1, from 2026" }));
  expect(screen.queryByLabelText("Segment 1 SOFA exemption")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 4, from 2040" }));
  expect(screen.queryByLabelText("Segment 4 SOFA exemption")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 2, from 2030" }));
  const second = screen.getByLabelText("Segment 2 SOFA exemption") as HTMLInputElement;
  expect(second.checked).toBe(false);
  fireEvent.click(second);
  expect(last.location_timeline!.map((s) => s.sofa_exemption ?? false)).toEqual([
    false,
    true,
    false,
    false,
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 3, from 2035" }));
  const third = screen.getByLabelText("Segment 3 SOFA exemption") as HTMLInputElement;
  expect(third.checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Edit Segment 2, from 2030" }));
  fireEvent.click(screen.getByLabelText("Segment 2 SOFA exemption"));
  expect(last.location_timeline![1].sofa_exemption).toBe(false);
});

test("state of domicile (Locations tab) lists only US-resident profiles and round-trips", () => {
  fakeServer();
  let last: Scenario = PLAN;
  function Own() {
    const [s, setS] = useState<Scenario>({ ...PLAN, locations: [MCCALL, SULMONA, STUTTGART] });
    return (
      <ScenarioForm
        scenario={s}
        onChange={(next) => {
          setS(next);
          last = next;
        }}
      />
    );
  }
  wrap(<Own />);
  openTab("Household");
  const household = document.getElementById("input-panel-household") as HTMLElement;
  expect(within(household).queryByLabelText("State of domicile")).toBeNull();
  openTab("Locations");
  const select = screen.getByLabelText("State of domicile") as HTMLSelectElement;
  const options = within(select)
    .getAllByRole("option")
    .map((o) => (o as HTMLOptionElement).value);
  expect(options).toEqual(["", "us-id-mccall"]); // blank = none; no Sulmona, no Stuttgart
  expect(select.value).toBe("");
  const tip = showHelp(null, "State of domicile");
  expect(within(tip).getByText(/Idaho taxes its residents on all income/)).toBeTruthy();
  expect(within(tip).getByText(/No credit is given for German tax/)).toBeTruthy();
  fireEvent.change(select, { target: { value: "us-id-mccall" } });
  expect(last.domicile_state_id).toBe("us-id-mccall");
  expect((screen.getByLabelText("State of domicile") as HTMLSelectElement).value).toBe(
    "us-id-mccall",
  );
  fireEvent.change(screen.getByLabelText("State of domicile"), { target: { value: "" } });
  expect(last.domicile_state_id).toBeNull();
});
