import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { LocationProfile, Scenario, YearRow } from "./api";
import { LocationPanel, TimelineComparePanel } from "./LocationPanel";
import LocationsPage from "./LocationsPage";
import { sourcedLeaves } from "./sourcedLeaves";
import { MCCALL, RESULT, SAMPLE, STUTTGART, SULMONA, TIMELINES } from "./testFixtures";
import ScenarioForm from "./ScenarioForm";
import { fakeServer, openTab, showHelp } from "./testServer";
import YearTable from "./YearTable";

afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** Compare where to live: one more option, a move to `placeId` in the suggested year. */
function addOption(placeId: string) {
  fireEvent.click(screen.getByRole("button", { name: "+ Add an option" }));
  const picks = screen.getAllByLabelText(/^Option [B-Z]: move to$/);
  fireEvent.change(picks[picks.length - 1]!, { target: { value: placeId } });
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
  expect(screen.getByText("No place chosen: US federal tax only")).toBeTruthy();
  // A new entry is a draft: written on "Add move" (the fixture's plan ends in 2027).
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  fireEvent.change(screen.getByLabelText("New move place"), {
    target: { value: "it-sulmona" },
  });
  const year = screen.getByLabelText("New move start year");
  fireEvent.change(year, { target: { value: "2027" } });
  fireEvent.blur(year);
  fireEvent.click(screen.getByRole("button", { name: "Add move" }));
  expect(last.location_timeline).toEqual([{ location_id: "it-sulmona", start_year: 2027 }]);
  fireEvent.click(screen.getByLabelText("Town population not over 20,000"));
  expect(last.locations![1].special_regime!.checklist[0].ticked).toBe(true);
  expect(screen.getByDisplayValue("1.0957")).toBeTruthy(); // EUR FX assumption
  // A new mortgage is a draft with its loan figures empty (I-S3), written on "Add mortgage".
  fireEvent.click(screen.getByRole("button", { name: "Add a mortgage" }));
  const draft = screen.getByRole("dialog", { name: "New mortgage" });
  const add = within(draft).getByRole("button", { name: "Add mortgage" });
  for (const [label, value] of [
    [/^Balance owed/, "250000"],
    [/^Annual rate/, "6"], // typed as a percent (I-S4), stored as 0.06
    [/^Monthly payment/, "1800"],
    [/^Months left/, "200"],
  ] as const) {
    const box = within(draft).getByLabelText(label);
    expect(box).toHaveValue(null);
    expect(add).toBeDisabled();
    fireEvent.change(box, { target: { value } });
  }
  fireEvent.change(within(draft).getByRole("combobox", { name: "Policy" }), {
    target: { value: "payoff" },
  });
  expect(within(draft).getByText("Payoff year")).toBeTruthy();
  expect(last.mortgage ?? null).toBeNull();
  fireEvent.click(add);
  expect(last.mortgage).toMatchObject({
    balance: "250000",
    annual_rate: "0.06",
    monthly_payment: "1800",
    remaining_months: 200,
    policy: "payoff",
  });
  expect(screen.queryByRole("dialog", { name: "New mortgage" })).toBeNull();
});

test("location sub-headings are h3, not h4 (no skipped heading level)", () => {
  fakeServer();
  wrap(<Harness onScenario={() => {}} />);
  expect(screen.getByRole("heading", { level: 3, name: "Places in this plan" })).toBeTruthy();
  // L-S5: the only h4s are a place card's own sections, under that h3.
  const h4 = screen.queryAllByRole("heading", { level: 4 }).map((h) => h.textContent);
  expect(new Set(h4)).toEqual(new Set(["About your household here"]));
});

test("Now and each move are rows; a move's year commits on blur and never passes a neighbour", () => {
  fakeServer();
  const start: Scenario = {
    ...PLAN,
    end_year: 2060,
    location_timeline: [
      { location_id: "us-id-mccall", start_year: 2026 },
      { location_id: "it-sulmona", start_year: 2031 },
      { location_id: "us-id-mccall", start_year: 2040 },
    ],
  };
  let last: Scenario = start;
  wrap(<Harness start={start} onScenario={(s) => (last = s)} />);
  const rows = screen.getByRole("list", { name: "Where you live, year by year" });
  expect(within(rows).getAllByRole("listitem")).toHaveLength(3); // Now + 2 moves
  expect(within(rows).getByRole("button", { name: /^Now: McCall, Idaho, 2026 – 2030/ }));
  // L-S2: the last move runs "onward", never "end of plan".
  expect(within(rows).getByText("2040 onward")).toBeTruthy();
  fireEvent.click(within(rows).getByRole("button", { name: /^Move in 2031/ }));
  const dialog = screen.getByRole("dialog", { name: "Move to Sulmona, Italy, 2031" });
  const year = within(dialog).getByLabelText("Move 2 start year");
  // Typing passes through 2, 20, 204: nothing is written, the title stays.
  for (const v of ["2", "20", "204"]) fireEvent.change(year, { target: { value: v } });
  expect(last).toBe(start);
  expect(screen.getByRole("dialog", { name: "Move to Sulmona, Italy, 2031" })).toBeTruthy();
  fireEvent.change(year, { target: { value: "2041" } });
  fireEvent.blur(year);
  expect(last).toBe(start); // would pass the 2040 move
  expect(within(dialog).getByText("Move it before 2040 or delete the 2040 move first."));
  fireEvent.change(year, { target: { value: "2026" } });
  fireEvent.keyDown(year, { key: "Enter" });
  expect(last).toBe(start);
  fireEvent.change(year, { target: { value: "2033" } });
  fireEvent.keyDown(year, { key: "Enter" });
  expect(last.location_timeline!.map((s) => s.start_year)).toEqual([2026, 2033, 2040]);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("timeline comparison lists results and blocked timelines with the values to fill", async () => {
  fakeServer();
  wrap(<TimelineComparePanel scenario={PLAN} />);
  addOption(SULMONA.id);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  const table = await screen.findByRole("table", { name: "Details by place" });
  expect(within(table).getByText("McCall, Idaho throughout")).toBeTruthy();
  expect(within(table).getByText("$61,000")).toBeTruthy();
  // L-S2: the value in words with its place, never the path.
  expect(
    within(table).getByText("Blocked: needs Sulmona, Italy: Income tax rates (table 1) (2026)"),
  ).toBeTruthy();
  expect(table.textContent).not.toMatch(/location:|local_tax/);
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
  addOption(SULMONA.id);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  const table = await screen.findByRole("table", { name: "Details by place" });
  const columns = within(table).getAllByRole("columnheader").length;
  const blocked = within(table).getByText(/Blocked:/);
  expect(columns).toBe(11); // timeline + 10 figures, property and wealth tax split
  expect(Number(blocked.getAttribute("colspan"))).toBe(columns - 1);
  vi.unstubAllGlobals();
});

test("location library shows sources, unverified values and assumptions", async () => {
  fakeServer();
  wrap(<LocationsPage route={{ plan: null, edit: null }} />);
  expect(await screen.findByText("To fill in: Income tax rates (table 1)")).toBeTruthy();
  expect(screen.getByText(/Assumption: Roth distributions/)).toBeTruthy();
  expect(screen.getByText("Assumptions (1)")).toBeTruthy();
  const ready = screen.getByRole("region", { name: "Ready-made places" });
  expect(within(ready).getAllByRole("heading", { level: 4 }).length).toBe(2);
  const leaves = sourcedLeaves(MCCALL);
  expect(leaves.map((l) => l.path)).toContain("local_tax.tables[0].schedule");
});

test("library shows user-provided and disputed values and asks for the Messbetrag", async () => {
  fakeServer();
  const { unmount } = wrap(<LocationsPage route={{ plan: null, edit: null }} />);
  const section = await screen.findByRole("region", { name: "Stuttgart (copy)" });
  expect(within(section).getByText(/official source says 1.67%/)).toBeTruthy();
  expect(within(section).getByText(/Grundsteuermessbetrag not entered/)).toBeTruthy();
  expect(within(section).getAllByText("user-provided").length).toBe(4);
  expect(within(section).getByText(/Cross-check: Confirmed: Hebesatz 160/)).toBeTruthy();
  expect(within(section).getByRole("link", { name: "Edit" })).toHaveAttribute(
    "href",
    "#/places/de-stuttgart-copy/edit",
  );
  unmount();
  wrap(<LocationsPage route={{ plan: null, edit: "de-stuttgart-copy" }} />);
  const box = (await screen.findByLabelText("Place JSON")) as HTMLTextAreaElement;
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
  // The move's fields are in its sheet: open each row in turn.
  const open = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
  open(/^Now: McCall/);
  expect(screen.queryByLabelText("Move 1 SOFA exemption")).toBeNull();
  open(/^Move in 2040/);
  expect(screen.queryByLabelText("Move 4 SOFA exemption")).toBeNull();
  open(/^Move in 2030/);
  const second = screen.getByLabelText("Move 2 SOFA exemption") as HTMLInputElement;
  expect(second.checked).toBe(false);
  fireEvent.click(second);
  expect(last.location_timeline!.map((s) => s.sofa_exemption ?? false)).toEqual([
    false,
    true,
    false,
    false,
  ]);
  // A saved second entry at the same place reads as a change of tax settings (D-L3).
  open(/^Move in 2035/);
  expect(screen.getByRole("button", { name: /^Move in 2035/ })).toHaveTextContent("Change in 2035");
  const third = screen.getByLabelText("Move 3 SOFA exemption") as HTMLInputElement;
  expect(third.checked).toBe(false);
  open(/^Move in 2030/);
  fireEvent.click(screen.getByLabelText("Move 2 SOFA exemption"));
  expect(last.location_timeline![1].sofa_exemption).toBe(false);
});

test("state of domicile (Locations tab) lists only US-resident profiles and round-trips", () => {
  fakeServer();
  let last: Scenario = PLAN;
  function Own() {
    // The domicile line shows once a move leaves the first place (L-S3).
    const [s, setS] = useState<Scenario>({
      ...PLAN,
      locations: [MCCALL, SULMONA, STUTTGART],
      location_timeline: [
        { location_id: MCCALL.id, start_year: 2026 },
        { location_id: STUTTGART.id, start_year: 2027 },
      ],
    });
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
  openTab("You and your household");
  const household = document.getElementById("input-panel-household") as HTMLElement;
  expect(
    within(household).queryByLabelText("A state that still taxes you after you leave"),
  ).toBeNull();
  openTab("Where you live");
  const select = screen.getByLabelText(
    "A state that still taxes you after you leave",
  ) as HTMLSelectElement;
  const options = within(select)
    .getAllByRole("option")
    .map((o) => (o as HTMLOptionElement).value);
  expect(options).toEqual(["", "us-id-mccall"]); // blank = none; no Sulmona, no Stuttgart
  expect(select.value).toBe("");
  const tip = showHelp(null, "A state that still taxes you after you leave");
  expect(within(tip).getByText(/Idaho taxes its residents on all income/)).toBeTruthy();
  expect(within(tip).getByText(/No credit is given for German tax/)).toBeTruthy();
  fireEvent.change(select, { target: { value: "us-id-mccall" } });
  expect(last.domicile_state_id).toBe("us-id-mccall");
  expect(
    (screen.getByLabelText("A state that still taxes you after you leave") as HTMLSelectElement)
      .value,
  ).toBe("us-id-mccall");
  fireEvent.change(screen.getByLabelText("A state that still taxes you after you leave"), {
    target: { value: "" },
  });
  expect(last.domicile_state_id).toBeNull();
});
