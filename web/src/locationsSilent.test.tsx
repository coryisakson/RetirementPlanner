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

test("Add segment opens an empty draft; Cancel and Esc leave the scenario untouched", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  let dialog = screen.getByRole("dialog", { name: "New segment" });
  expect(within(dialog).getByLabelText("New segment location")).toHaveValue("");
  expect(within(dialog).getByLabelText("New segment start year")).toHaveValue(null);
  expect(within(dialog).getByRole("button", { name: "Add this segment" })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText("New segment location"), {
    target: { value: STUTTGART.id },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  dialog = screen.getByRole("dialog", { name: "New segment" });
  expect(within(dialog).getByLabelText("New segment location")).toHaveValue(""); // a fresh draft
  fireEvent.keyDown(within(dialog).getByLabelText("New segment location"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls).toEqual([]);
  expect(screen.getByText(/No entry saved: McCall, Idaho counts as where you live/)).toBeTruthy();
});

test("a draft is added only with a place and a year after the start year, inside the plan", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  const dialog = screen.getByRole("dialog", { name: "New segment" });
  const add = within(dialog).getByRole("button", { name: "Add this segment" });
  const year = within(dialog).getByLabelText("New segment start year");
  fireEvent.change(year, { target: { value: "2031" } });
  expect(add).toBeDisabled(); // no place yet
  fireEvent.change(within(dialog).getByLabelText("New segment location"), {
    target: { value: STUTTGART.id },
  });
  // The start year is where you live now: an Add never replaces it.
  fireEvent.change(year, { target: { value: "2026" } });
  expect(add).toBeDisabled();
  expect(within(dialog).getByRole("status")).toHaveTextContent("Enter a year from 2027 to 2060.");
  fireEvent.change(year, { target: { value: "2061" } });
  expect(add).toBeDisabled();
  fireEvent.change(year, { target: { value: "2031" } });
  expect(add).toBeEnabled();
  expect(calls).toEqual([]);
  fireEvent.click(add);
  expect(calls).toHaveLength(1);
  expect(calls[0].location_timeline).toEqual([{ location_id: STUTTGART.id, start_year: 2031 }]);
  expect(screen.queryByRole("dialog")).toBeNull();

  // A second entry in the same year would overlap: blocked in the draft.
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  const again = screen.getByRole("dialog", { name: "New segment" });
  fireEvent.change(within(again).getByLabelText("New segment location"), {
    target: { value: MCCALL.id },
  });
  fireEvent.change(within(again).getByLabelText("New segment start year"), {
    target: { value: "2031" },
  });
  expect(within(again).getByRole("button", { name: "Add this segment" })).toBeDisabled();
  expect(within(again).getByRole("status")).toHaveTextContent("An entry already starts in 2031.");
});

test("no code path picks the first listed place", () => {
  expect(src).not.toContain("profiles[0]");
  expect(src).not.toContain("locations[0]");
});

test("a new home and a new property start where you live now, not at the first place", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a home" }));
  expect(calls.at(-1)!.home!.location_id).toBe(MCCALL.id);
  fireEvent.click(screen.getByRole("button", { name: "Add a property" }));
  expect(calls.at(-1)!.properties![0].location_id).toBe(MCCALL.id);
});

test("with a saved entry from the start year, that entry's place is where you live now", () => {
  fakeServer();
  const calls: Scenario[] = [];
  const start = { ...PLAN, location_timeline: [{ location_id: SULMONA.id, start_year: 2026 }] };
  wrap(<Harness start={{ ...start, locations: [STUTTGART, MCCALL, SULMONA] }} calls={calls} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a home" }));
  expect(calls.at(-1)!.home!.location_id).toBe(SULMONA.id);
});

test("the home and domicile lists include the plan's own place when it is not a plan copy", () => {
  fakeServer();
  const own = { ...PLAN, locations: [STUTTGART], home: { value: "1.00", location_id: MCCALL.id } };
  wrap(<Harness start={own} calls={[]} />);
  const options = (name: string) =>
    within(screen.getByRole("combobox", { name }))
      .getAllByRole("option")
      .map((o) => o.textContent);
  expect(options("Located at")).toEqual(["Stuttgart (copy)", "McCall, Idaho"]);
  expect(screen.getByRole("combobox", { name: "Located at" })).toHaveValue(MCCALL.id);
  expect(options("State of domicile")).toEqual(["None", "McCall, Idaho"]);
});

test("a wizard plan holds only its own place; the library keeps the seeds", () => {
  const draft = blankDraft({ ...PLAN, locations: [STUTTGART, SULMONA, MCCALL] });
  expect(draft.locations!.map((p) => p.id)).toEqual([MCCALL.id]);
  expect(draft.location!.id).toBe(MCCALL.id);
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
  fireEvent.click(screen.getByRole("button", { name: "Compare timelines" }));
  await screen.findByRole("table", { name: "Timeline details" });
  const call = server.fetchMock.mock.calls.find(([u]) =>
    String(u).endsWith("/api/strategies/timelines"),
  )!;
  const body = JSON.parse(String(call[1]!.body)) as {
    candidates: { label: string; timeline: { start_year: number }[] }[];
  };
  const move = body.candidates.find((c) => c.timeline.length === 2)!;
  expect(move.label).toBe("McCall, Idaho to 2030, then Stuttgart (copy)");
  expect(move.timeline.map((s) => s.start_year)).toEqual([2026, 2031]);
});
