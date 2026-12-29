// Locations slice L-S3 (locations-ui.md §2.1-§3): the Where you live tab as Now + moves. No
// results change: only what the user does writes to the plan, and a saved plan is never
// rewritten by opening the tab (the engine is untouched; tests/test_locations_ls1.py pins the
// sample's projection).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import src from "./WhereYouLive.tsx?raw";
import { MCCALL, SAMPLE, STUTTGART, SULMONA } from "./testFixtures";
import { fakeServer } from "./testServer";
import { moveYearProblem, nowPosition, samePlaceProblem, sortedEntries } from "./WhereYouLive";

afterEach(() => vi.useRealTimers());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2060,
  location: MCCALL,
  locations: [MCCALL, STUTTGART],
  location_timeline: [
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2031 },
    { location_id: MCCALL.id, start_year: 2040 },
  ],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.08" } },
  domicile_state_id: null,
};

function Harness({ start, calls }: { start: Scenario; calls: Scenario[] }) {
  const [s, setS] = useState(start);
  return (
    <LocationPanel
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
    />
  );
}

const rows = () => screen.getByRole("list", { name: "Where you live, year by year" });

test("the tab reads strip, Now, moves, Add a move, places, More options, How this works", () => {
  fakeServer();
  const calls: Scenario[] = [];
  const { container } = wrap(<Harness start={PLAN} calls={calls} />);
  const tab = container.querySelector("#collapse-locations, [id$='locations']") ?? container;
  const order = [
    screen.getByTestId("year-strip"),
    within(rows()).getByRole("button", { name: /^Now: McCall, Idaho, 2026 – 2030/ }),
    within(rows()).getByRole("button", { name: /^Move in 2031: Stuttgart \(copy\), 2031 – 2039/ }),
    screen.getByRole("button", { name: "Add a move" }),
    screen.getByRole("heading", { name: "Places in this plan" }),
    screen.getByText("More options"),
    screen.getAllByText("How this works").at(-1)!,
  ];
  for (let i = 1; i < order.length; i++)
    expect(
      order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  expect(screen.getByTestId("year-strip")).toHaveAttribute("aria-hidden", "true");
  expect(tab.textContent).toContain("2040 onward");
  // Opening a saved plan writes nothing.
  expect(calls).toEqual([]);
});

test("Now is a row with no saved entry, and the old info note is gone from the tab", () => {
  fakeServer();
  wrap(<Harness start={{ ...PLAN, location_timeline: [] }} calls={[]} />);
  expect(within(rows()).getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /^Now: McCall, Idaho, 2026 onward/ })).toBeTruthy();
  expect(screen.queryByRole("note", { name: "Where you live note" })).toBeNull();
});

test("a saved entry before the start year shows as Now with the year it was entered as", () => {
  fakeServer();
  const old = { ...PLAN, location_timeline: [{ location_id: MCCALL.id, start_year: 1990 }] };
  wrap(<Harness start={old} calls={[]} />);
  expect(screen.getByText("(entered as 1990, counts from 2026)")).toBeTruthy();
});

test("year rules: strictly between the neighbours, inside the plan", () => {
  const entries = sortedEntries(PLAN);
  expect(nowPosition(PLAN, entries)).toBe(0);
  expect(moveYearProblem(PLAN, entries, 1, 2035)).toBeNull();
  expect(moveYearProblem(PLAN, entries, 1, 2026)).toMatch(/change Now/);
  expect(moveYearProblem(PLAN, entries, 1, 2040)).toBe(
    "Move it before 2040 or delete the 2040 move first.",
  );
  expect(moveYearProblem(PLAN, entries, 2, 2031)).toBe(
    "Move it after 2031 or delete the 2031 move first.",
  );
  expect(moveYearProblem(PLAN, entries, 2, 2061)).toBe("The plan ends in 2060.");
  expect(moveYearProblem(PLAN, entries, 2, null)).toBe("Enter a year, like 2031.");
});

test("a move to the place you already live at is blocked, in the add and the edit sheet", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  expect(samePlaceProblem(PLAN, 2035, STUTTGART.id, [MCCALL, STUTTGART])).toBe(
    "You already live in Stuttgart (copy) then.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  const add = screen.getByRole("dialog", { name: "Add a move" });
  fireEvent.change(within(add).getByLabelText("New move place"), {
    target: { value: STUTTGART.id },
  });
  const year = within(add).getByLabelText("New move start year");
  fireEvent.change(year, { target: { value: "2035" } });
  fireEvent.keyDown(year, { key: "Enter" });
  expect(within(add).getByText("You already live in Stuttgart (copy) then.")).toBeTruthy();
  expect(within(add).getByRole("button", { name: "Add move" })).toBeDisabled();
  fireEvent.click(within(add).getByRole("button", { name: "Cancel" }));

  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2031/ }));
  const edit = screen.getByRole("dialog", { name: "Move to Stuttgart (copy), 2031" });
  fireEvent.change(within(edit).getByLabelText("Move 2 place"), { target: { value: MCCALL.id } });
  expect(within(edit).getByText("You already live in McCall, Idaho then.")).toBeTruthy();
  expect(calls).toEqual([]);
});

test("a move to a library place copies that place into the plan", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  const add = screen.getByRole("dialog", { name: "Add a move" });
  await within(add).findByRole("option", { name: "Sulmona, Italy" });
  fireEvent.change(within(add).getByLabelText("New move place"), {
    target: { value: SULMONA.id },
  });
  // Quick picks set the year (the box follows).
  fireEvent.click(within(add).getByRole("button", { name: "You turn 65, 2033" }));
  const year = within(add).getByLabelText("New move start year") as HTMLInputElement;
  expect(year).toHaveValue("2033");
  expect(within(add).getByText(/Ages then: you 65 · your spouse 63/)).toBeTruthy();
  fireEvent.change(year, { target: { value: "2045" } });
  fireEvent.blur(year);
  fireEvent.click(within(add).getByRole("button", { name: "Add move" }));
  const last = calls.at(-1)!;
  expect(last.location_timeline!.map((s) => [s.location_id, s.start_year])).toEqual([
    [MCCALL.id, 2026],
    [STUTTGART.id, 2031],
    [MCCALL.id, 2040],
    [SULMONA.id, 2045],
  ]);
  expect(last.locations!.map((p) => p.id)).toEqual([MCCALL.id, STUTTGART.id, SULMONA.id]);
});

test("deleting a move says which place runs on, and Undo restores the exact plan", () => {
  vi.useFakeTimers();
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2040/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete move" }));
  expect(screen.getByRole("status")).toHaveTextContent(
    "Move to McCall, Idaho removed. Stuttgart (copy) now runs onward.",
  );
  expect(calls.at(-1)!.location_timeline).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(calls.at(-1)).toEqual(PLAN);
  expect(calls.at(-1)!.location_timeline).toBe(PLAN.location_timeline);

  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2031/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete move" }));
  expect(screen.getByText(/McCall, Idaho now runs to 2039\./)).toBeTruthy();
  act(() => vi.advanceTimersByTime(6000));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("Change Now to a library place keeps the old place in the plan", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  const start = { ...PLAN, locations: [STUTTGART], location_timeline: [] };
  wrap(<Harness start={start} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: /^Now: McCall/ }));
  const sheet = screen.getByRole("dialog", { name: "Where you live now" });
  await within(sheet).findByRole("option", { name: "Sulmona, Italy" });
  fireEvent.change(within(sheet).getByLabelText("Where you live now"), {
    target: { value: SULMONA.id },
  });
  const last = calls.at(-1)!;
  expect(last.location!.id).toBe(SULMONA.id);
  expect(last.location_timeline).toEqual([]);
  expect(last.locations!.map((p) => p.id)).toEqual([STUTTGART.id, MCCALL.id, SULMONA.id]);
});

test("Now abroad with no saved entry still offers SOFA and FEIE; ticking one saves the entry", () => {
  fakeServer();
  const calls: Scenario[] = [];
  // The plan's own place is not in `locations` (an imported plan): the entry brings it in, or the
  // server would refuse the timeline.
  const abroad: Scenario = {
    ...PLAN,
    location: STUTTGART,
    locations: [],
    location_timeline: [],
    taxpayer: { ...PLAN.taxpayer, retirement_date: "2035-01-01" },
  };
  wrap(<Harness start={abroad} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: /^Now: Stuttgart/ }));
  const sheet = screen.getByRole("dialog", { name: "Where you live now" });
  expect(within(sheet).getByRole("group", { name: "Move 1 FEIE" })).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(within(sheet).getByLabelText("Move 1 SOFA exemption"));
  const last = calls.at(-1)!;
  expect(last.location_timeline).toEqual([
    { location_id: STUTTGART.id, start_year: 2026, sofa_exemption: true },
  ]);
  expect(last.locations!.map((p) => p.id)).toEqual([STUTTGART.id]);
  expect(last.location).toBe(STUTTGART);
});

test("domicile only once a move leaves; an empty rate on the card; a set one in More options", () => {
  fakeServer();
  const stay = {
    ...PLAN,
    location_timeline: [],
    assumptions: { ...PLAN.assumptions, fx: {} },
  };
  const { unmount } = wrap(<Harness start={stay} calls={[]} />);
  expect(screen.queryByLabelText("A state that still taxes you after you leave")).toBeNull();
  const rate = screen.getByLabelText("US dollars per EUR");
  expect(rate.closest("details")).toBeNull(); // not folded
  expect(screen.getByText("Needed: 1 EUR = $")).toBeTruthy();
  // Typing a rate keeps the field where it is.
  fireEvent.change(rate, { target: { value: "1.1" } });
  expect(screen.getByLabelText("US dollars per EUR").closest("details")).toBeNull();
  unmount();

  wrap(<Harness start={PLAN} calls={[]} />);
  const more = screen.getByText("More options").closest("details")!;
  expect(more.open).toBe(false);
  expect(within(more).getByLabelText("A state that still taxes you after you leave"));
  expect(within(more).getByLabelText("US dollars per EUR")).toHaveDisplayValue("1.08");
  expect(more.querySelector("summary")).toHaveTextContent("Exchange rate: 1 EUR = $1.08");
});

test("FEIE shows only with wages in the move's years, its law text behind Why?", () => {
  fakeServer();
  const retired = {
    ...PLAN,
    taxpayer: { ...PLAN.taxpayer, retirement_date: "2028-01-01" },
  };
  const { unmount } = wrap(<Harness start={retired} calls={[]} />);
  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2031/ }));
  expect(screen.queryByRole("group", { name: "Move 2 FEIE" })).toBeNull();
  // SOFA is for German places only.
  expect(screen.getByLabelText("Move 2 SOFA exemption")).toBeTruthy();
  unmount();

  const working = { ...PLAN, taxpayer: { ...PLAN.taxpayer, retirement_date: "2035-01-01" } };
  wrap(<Harness start={working} calls={[]} />);
  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2031/ }));
  const feie = screen.getByRole("group", { name: "Move 2 FEIE" });
  const why = within(feie).getByText("Why?").closest("details")!;
  expect(why.open).toBe(false);
  expect(within(why).getByText(/IRC 911\(e\)/)).toBeTruthy();
});

test("no code path picks the first listed place", () => {
  expect(src).not.toContain("profiles[0]");
  expect(src).not.toContain("locations[0]");
});
