// Locations slice L-S1 (locations-ui.md): no silent moves, no invented places. New items and new
// plans only; a saved plan's inputs are never rewritten (the engine side is pinned by
// tests/test_locations_ls1.py).
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";
import type { Scenario } from "./api";
import { LocationPanel, suggestedMoveYear, TimelineComparePanel } from "./LocationPanel";
import src from "./LocationPanel.tsx?raw";
import { MCCALL, SAMPLE, STUTTGART, SULMONA } from "./testFixtures";
import { fakeServer } from "./testServer";
import { blankDraft } from "./wizardDraft";

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

// Stuttgart is listed first, as in the sample: it must never be picked for the user.
const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2060,
  location: MCCALL,
  locations: [STUTTGART, MCCALL],
  location_timeline: [],
  home: null,
  properties: [],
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

test("Add a move opens an empty draft; Cancel and Esc leave the scenario untouched", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  let dialog = screen.getByRole("dialog", { name: "Add a move" });
  expect(within(dialog).getByLabelText("New move place")).toHaveValue("");
  expect(within(dialog).getByLabelText("New move start year")).toHaveValue("");
  expect(within(dialog).getByRole("button", { name: "Add move" })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText("New move place"), {
    target: { value: STUTTGART.id },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  dialog = screen.getByRole("dialog", { name: "Add a move" });
  expect(within(dialog).getByLabelText("New move place")).toHaveValue(""); // a fresh draft
  fireEvent.keyDown(within(dialog).getByLabelText("New move place"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls).toEqual([]);
  expect(screen.getByRole("button", { name: /^Now: McCall, Idaho, 2026 onward/ })).toBeTruthy();
});

test("a draft is added only with a place and a year after the start year, inside the plan", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  const dialog = screen.getByRole("dialog", { name: "Add a move" });
  const add = within(dialog).getByRole("button", { name: "Add move" });
  const year = within(dialog).getByLabelText("New move start year");
  // The year commits on blur or Enter, not per keystroke.
  const type = (v: string) => {
    fireEvent.change(year, { target: { value: v } });
    fireEvent.blur(year);
  };
  type("2031");
  expect(add).toBeDisabled(); // no place yet
  fireEvent.change(within(dialog).getByLabelText("New move place"), {
    target: { value: STUTTGART.id },
  });
  // The start year is where you live now: an Add never replaces it.
  type("2026");
  expect(add).toBeDisabled();
  expect(within(dialog).getByText("Enter a year from 2027 to 2060.")).toBeTruthy();
  type("2061");
  expect(add).toBeDisabled();
  type("2031");
  expect(add).toBeEnabled();
  expect(within(dialog).getByText(/You live in McCall, Idaho until then/)).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(add);
  expect(calls).toHaveLength(1);
  expect(calls[0].location_timeline).toEqual([{ location_id: STUTTGART.id, start_year: 2031 }]);
  expect(screen.queryByRole("dialog")).toBeNull();

  // A second entry in the same year would overlap: blocked in the draft.
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  const again = screen.getByRole("dialog", { name: "Add a move" });
  fireEvent.change(within(again).getByLabelText("New move place"), {
    target: { value: MCCALL.id },
  });
  const second = within(again).getByLabelText("New move start year");
  fireEvent.change(second, { target: { value: "2031" } });
  fireEvent.blur(second);
  expect(within(again).getByRole("button", { name: "Add move" })).toBeDisabled();
  expect(within(again).getByText("A move already starts in 2031.")).toBeTruthy();
});

test("no code path picks the first listed place", () => {
  expect(src).not.toContain("profiles[0]");
  expect(src).not.toContain("locations[0]");
});

test("a new home and a new property start where you live now, not at the first place", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  // Both are drafts (I-S3): the place is filled in, the value is not, and nothing is written.
  fireEvent.click(screen.getByRole("button", { name: "Add a home" }));
  const home = screen.getByRole("dialog", { name: "New home" });
  expect(within(home).getByRole("combobox", { name: "Where is the home?" })).toHaveValue(MCCALL.id);
  expect(within(home).getByLabelText(/^Home value/)).toHaveValue(null);
  fireEvent.click(within(home).getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Add a property" }));
  const property = screen.getByRole("dialog", { name: "New property" });
  expect(within(property).getByLabelText("Property 1 located at")).toHaveValue(MCCALL.id);
  expect(within(property).getByLabelText("Property 1 value")).toHaveValue(null);
  expect(calls).toEqual([]);
});

test("with a saved entry from the start year, that entry's place is where you live now", () => {
  fakeServer();
  const calls: Scenario[] = [];
  const start = { ...PLAN, location_timeline: [{ location_id: SULMONA.id, start_year: 2026 }] };
  wrap(<Harness start={{ ...start, locations: [STUTTGART, MCCALL, SULMONA] }} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a home" }));
  const home = screen.getByRole("dialog", { name: "New home" });
  fireEvent.change(within(home).getByLabelText(/^Home value/), { target: { value: "300000" } });
  fireEvent.click(within(home).getByRole("button", { name: "Add home" }));
  expect(calls.at(-1)!.home).toEqual({ value: "300000", location_id: SULMONA.id });
});

test("the home and domicile lists include the plan's own place when it is not a plan copy", () => {
  fakeServer();
  // A move abroad: the domicile line shows (L-S3).
  const own = {
    ...PLAN,
    locations: [STUTTGART],
    location_timeline: [{ location_id: STUTTGART.id, start_year: 2031 }],
    home: { value: "1.00", location_id: MCCALL.id },
  };
  wrap(<Harness start={own} calls={[]} />);
  const options = (name: string) =>
    within(screen.getByRole("combobox", { name }))
      .getAllByRole("option")
      .map((o) => o.textContent);
  expect(options("Where is the home?")).toEqual(["Stuttgart (copy)", "McCall, Idaho"]);
  expect(screen.getByRole("combobox", { name: "Where is the home?" })).toHaveValue(MCCALL.id);
  expect(options("A state that still taxes you after you leave")).toEqual([
    "None",
    "McCall, Idaho",
  ]);
});

test("a wizard plan holds no place until step 1 picks one; the library keeps the seeds", () => {
  // I-S2: the sample's own place is no longer kept either (WizardIs2.test.tsx picks one).
  const draft = blankDraft({ ...PLAN, locations: [STUTTGART, SULMONA, MCCALL] });
  expect(draft.locations).toEqual([]);
  expect(draft.location).toBeNull();
  expect(blankDraft({ ...PLAN, location: null }).locations).toEqual([]);
});

test("the comparison's move year follows the first retirement, never a fixed year", async () => {
  const server = fakeServer();
  // Alex retires 2030-07-01: the first full retired year is 2031.
  expect(suggestedMoveYear(PLAN)).toBe(2031);
  const sam = { ...PLAN.spouse!, retirement_date: "2029-01-01" };
  expect(suggestedMoveYear({ ...PLAN, spouse: sam })).toBe(2029); // retired the whole year
  expect(suggestedMoveYear({ ...PLAN, start_year: 2040 })).toBe(2041); // already retired
  const noDates = { ...PLAN, taxpayer: { ...PLAN.taxpayer, retirement_date: null }, spouse: null };
  expect(suggestedMoveYear(noDates)).toBe(2027);

  wrap(<TimelineComparePanel scenario={{ ...PLAN, locations: [MCCALL, STUTTGART] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  await screen.findByRole("table", { name: "Details by place" });
  const call = server.fetchMock.mock.calls.find(([u]) =>
    String(u).endsWith("/api/strategies/timelines"),
  )!;
  const body = JSON.parse(String(call[1]!.body)) as {
    candidates: { label: string; timeline: { start_year: number }[] }[];
  };
  // L-S7: the plan, then the one suggested move (the engine keeps Now until it starts).
  expect(body.candidates.map((c) => c.label)).toEqual([
    "A: Stay in McCall, Idaho",
    "B: Move to Stuttgart (copy) in 2031",
  ]);
  expect(body.candidates[1]!.timeline.map((s) => s.start_year)).toEqual([2031]);
});
