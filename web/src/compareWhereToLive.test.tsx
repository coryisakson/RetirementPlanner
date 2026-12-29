// Locations slice L-S7 (locations-ui.md §2.9, decision D-L5): Compare where to live. Option A is
// the plan's own Now and moves exactly as saved; the other options are built by the user (one
// suggested at most); a comparison never changes the plan; "Use option X in my plan" writes the
// moves with an undo; a blocked option links to its place's "To fill in".
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { BudgetYear, LocationProfile, Scenario, TimelineComparison, TimelineRow } from "./api";
import {
  defaultOptions,
  LocationsSection,
  optionTimeline,
  TimelineComparePanel,
  whereAnswer,
} from "./LocationPanel";
import { revealPlace } from "./placesRoute";
import { MCCALL, SAMPLE, STUTTGART, SULMONA, TIMELINES } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

// McCall now, Stuttgart from 2040 (with its own tax settings), two other places: no suggestion.
const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2060,
  location: MCCALL,
  locations: [MCCALL, SULMONA, STUTTGART],
  location_timeline: [
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2040, sofa_exemption: true },
  ],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.0957" } },
};

const BUDGET: BudgetYear = {
  living: "2000000",
  one_off: "0",
  inheritance_tax: "0",
  health_premiums: "100000",
  out_of_pocket: "50000",
  housing: "400000",
  local_costs: "0",
  spending_lines: "2550000",
  income_taxes: "300000",
  total: "2850000",
  property_tax: "0",
  wealth_tax: "0",
  health_abroad: "0",
};

const ran = (label: string, left: string, budget: BudgetYear): TimelineRow => ({
  ...TIMELINES.rows[0]!,
  label,
  after_tax_ending_balance: left,
  lifetime_budget: budget,
});

const blocked = (label: string): TimelineRow => ({
  ...TIMELINES.rows[1]!,
  label,
  blocked_paths: ["location:it-sulmona.special_regime.rate (2031)"],
});

/** Serve `rows` for the comparison; returns the candidates each call sent. */
function serveTimelines(rows: (sent: { label: string }[]) => TimelineRow[]) {
  const server = fakeServer();
  const served = globalThis.fetch;
  const sent: { label: string; timeline: unknown[] }[][] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (url !== "/api/strategies/timelines") return served(url, init);
    const body = JSON.parse(String(init!.body)) as {
      candidates: { label: string; timeline: unknown[] }[];
    };
    sent.push(body.candidates);
    const out: TimelineComparison = { rows: rows(body.candidates), best: null, reason: "engine" };
    return Promise.resolve(new Response(JSON.stringify(out)));
  });
  return { server, sent };
}

function Harness({ start, calls }: { start: Scenario; calls: Scenario[] }) {
  const [s, setS] = useState(start);
  return (
    <TimelineComparePanel
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
      onFillIn={(id) => calls.push({ ...s, domicile_state_id: `fill:${id}` })}
    />
  );
}

function addOption(placeId: string, year?: string) {
  fireEvent.click(screen.getByRole("button", { name: "+ Add an option" }));
  const picks = screen.getAllByLabelText(/^Option [B-Z]: move to$/);
  fireEvent.change(picks[picks.length - 1]!, { target: { value: placeId } });
  if (year) {
    const years = screen.getAllByLabelText(/^Option [B-Z]: move year$/);
    const box = years[years.length - 1]!;
    fireEvent.change(box, { target: { value: year } });
    fireEvent.blur(box);
  }
}

test("option A is the plan's own moves as saved; other options come only from the user", async () => {
  const { sent } = serveTimelines((c) => c.map((x) => ran(x.label, "900000", BUDGET)));
  wrap(<TimelineComparePanel scenario={PLAN} />);
  const options = screen.getByRole("list", { name: "Options" });
  // Two other places: nothing is suggested, only A shows and Compare waits for an option.
  expect(within(options).getAllByRole("listitem")).toHaveLength(1);
  expect(options.textContent).toContain("McCall, Idaho, then Stuttgart (copy) from 2040");
  expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
  addOption(SULMONA.id);
  addOption(SULMONA.id, "2045");
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  await screen.findByRole("list", { name: "Options compared" });
  expect(sent).toHaveLength(1);
  const [a, b, c] = sent[0]!;
  expect(a!.label).toBe("A: McCall, Idaho, then Stuttgart (copy) from 2040");
  // Byte for byte the saved moves (tax settings included): A runs as the saved plan runs.
  expect(JSON.stringify(a!.timeline)).toBe(JSON.stringify(PLAN.location_timeline));
  // B moves in the first full retired year; the 2040 move after it is not part of B.
  expect(b).toEqual({
    label: "B: Move to Sulmona, Italy in 2031",
    timeline: [
      { location_id: MCCALL.id, start_year: 2026 },
      { location_id: SULMONA.id, start_year: 2031 },
    ],
  });
  expect(c!.timeline).toEqual([
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2040, sofa_exemption: true },
    { location_id: SULMONA.id, start_year: 2045 },
  ]);
});

test("the one suggestion: a move to the plan's only other place after the first retirement", () => {
  const one = { ...PLAN, locations: [MCCALL, SULMONA], location_timeline: [] };
  expect(defaultOptions(one)).toEqual([{ key: 1, placeId: SULMONA.id, year: 2031 }]);
  expect(defaultOptions(PLAN)).toEqual([]); // two others
  expect(defaultOptions({ ...one, locations: [MCCALL] })).toEqual([]);
  // Already living there in that year: nothing to suggest.
  const moved = { ...one, location_timeline: [{ location_id: SULMONA.id, start_year: 2028 }] };
  expect(defaultOptions(moved)).toEqual([]);
  expect(optionTimeline(moved, MCCALL.id, 2035)).toEqual([
    { location_id: SULMONA.id, start_year: 2028 },
    { location_id: MCCALL.id, start_year: 2035 },
  ]);
});

test("with no other place the panel offers to add one, from the tab or the library", () => {
  fakeServer();
  wrap(<TimelineComparePanel scenario={{ ...PLAN, locations: [MCCALL], location_timeline: [] }} />);
  expect(screen.getByText(/no other places in this plan yet/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Find one in the library" })).toHaveAttribute(
    "href",
    "#/places",
  );
});

test("year and place are checked at the option: inside the plan, not where you already live", () => {
  fakeServer();
  wrap(<TimelineComparePanel scenario={PLAN} />);
  addOption(MCCALL.id);
  expect(screen.getByText("You already live in McCall, Idaho then.")).toBeTruthy();
  const year = screen.getByLabelText("Option B: move year");
  fireEvent.change(year, { target: { value: "2026" } });
  fireEvent.blur(year);
  expect(screen.getByText("Enter a year from 2027 to 2060.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Remove option B" }));
  expect(screen.queryByLabelText("Option B: move year")).toBeNull();
});

test("the answer names the best option and its main cost difference", async () => {
  const cheaper = { ...BUDGET, income_taxes: "100000" };
  serveTimelines(() => [ran("A", "900000", BUDGET), ran("B", "1112000", cheaper), blocked("C")]);
  wrap(<TimelineComparePanel scenario={PLAN} />);
  addOption(SULMONA.id);
  addOption(STUTTGART.id, "2035");
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(
    await screen.findByText(
      "Option B (Move to Sulmona, Italy in 2031) leaves $212,000 more at the end than your plan today, mainly lower taxes. 1 option can't run yet: fill in its values below.",
    ),
  ).toBeTruthy();
  // The plan best: compared with the runner-up.
  const rows = [ran("A", "1000000", cheaper), ran("B", "990000", BUDGET)];
  const opts = [
    { letter: "A", text: "Stay in McCall, Idaho", timeline: [] },
    { letter: "B", text: "Move to Sulmona, Italy in 2031", timeline: [] },
  ];
  expect(whereAnswer(rows, opts)).toBe(
    "Your plan today leaves the most at the end: $10,000 more than option B (Move to Sulmona, Italy in 2031), mainly lower taxes.",
  );
});

test("comparing never changes the plan; Use option B writes its moves, Undo puts them back", async () => {
  serveTimelines((c) => c.map((x, i) => ran(x.label, i ? "950000" : "900000", BUDGET)));
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  addOption(SULMONA.id);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  const results = await screen.findByRole("list", { name: "Options compared" });
  expect(calls).toEqual([]); // the run used a copy
  // A is the plan: it has no "Use" button.
  expect(
    within(results)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Use option B in my plan"]);
  fireEvent.click(within(results).getByRole("button", { name: "Use option B in my plan" }));
  expect(calls).toHaveLength(1);
  expect(calls[0]!.location_timeline).toEqual([
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: SULMONA.id, start_year: 2031 },
  ]);
  // Nothing else changed.
  expect({ ...calls[0]!, location_timeline: null }).toEqual({ ...PLAN, location_timeline: null });
  expect(screen.getByText(/Your moves now follow option B/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(JSON.stringify(calls[1])).toBe(JSON.stringify(PLAN));
});

test("a blocked option says how many values to fill in, in words, with a link to the place", async () => {
  serveTimelines((c) => c.map((x, i) => (i ? blocked(x.label) : ran(x.label, "900000", BUDGET))));
  const calls: Scenario[] = [];
  const { container } = wrap(<Harness start={PLAN} calls={calls} />);
  addOption(SULMONA.id);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  const results = await screen.findByRole("list", { name: "Options compared" });
  expect(results.textContent).toContain("Can't run yet: fill in 1 value");
  expect(container.textContent).not.toMatch(/location:|special_regime/);
  fireEvent.click(
    within(results).getByRole("button", { name: "Fill in 1 value for Sulmona, Italy ›" }),
  );
  expect(calls.map((s) => s.domicile_state_id)).toEqual(["fill:it-sulmona"]);
});

test("Fill in opens the place's card on its To fill in, even when the card was folded", async () => {
  fakeServer();
  const open = {
    ...SULMONA,
    special_regime: { ...SULMONA.special_regime!, rate: { value: null } },
  };
  const plan = { ...PLAN, locations: [MCCALL, open as LocationProfile] };
  localStorage.setItem(`rp.open.location.${SULMONA.id}`, "0");
  wrap(<LocationsSection scenario={plan} onChange={() => {}} />);
  expect(await screen.findByTestId(`summary-location.${SULMONA.id}`)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "To fill in" })).toBeNull();
  act(() => revealPlace(SULMONA.id));
  expect(await screen.findByRole("heading", { name: "To fill in" })).toBeTruthy();
});
