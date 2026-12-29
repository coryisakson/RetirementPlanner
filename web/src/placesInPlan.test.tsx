// Locations slice L-S5 (locations-ui.md §2.4): places in a plan. Each card says "Ready ✓" or
// "N to fill in", what the place covers and what uses it. Empty values are filled in on the card
// and stored as "Provided by you, <date>". A place in use can't be removed; an unused one is
// removed with undo. Library updates are shown for review and change the plan only on Apply
// (D-L7). Opening a saved plan writes nothing (the engine is untouched;
// tests/test_locations_ls5.py pins the sample's projection).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { LocationProfile, Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import { applyChanges, libraryChanges } from "./PlaceCard";
import { MCCALL, SAMPLE, STUTTGART, SULMONA } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.useRealTimers());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const SULMONA_GAPS: LocationProfile = {
  ...SULMONA,
  inheritance: {
    method: "marginal",
    exemptions: [
      {
        relationship: "spouse",
        tax_class: "direct_line",
        exemption: { value: null, todo: "TODO(verify) franchigia (expected 1,000,000 EUR)." },
      },
    ],
    bands: { value: null, todo: "TODO(verify) rates by class" },
  },
};

// The plan's Stuttgart copy has an older care-insurance rate than the library's.
const OLD_STUTTGART: LocationProfile = {
  ...STUTTGART,
  health: {
    ...STUTTGART.health!,
    components: [
      {
        ...(STUTTGART.health!.components as Record<string, unknown>[])[0],
        rate: { value: "0.034", source: "official-source-old", verified: "2025-01-01" },
      },
    ],
  },
};

const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2060,
  location: MCCALL,
  locations: [MCCALL, OLD_STUTTGART, SULMONA_GAPS],
  location_timeline: [
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2031 },
    { location_id: MCCALL.id, start_year: 2040 },
  ],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.08" } },
  domicile_state_id: null,
  home: { value: "500000.00", location_id: MCCALL.id },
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

const status = (id: string) => screen.getByTestId(`place-status-${id}`);
const today = new Date().toISOString().slice(0, 10);

test("each card says Ready or N to fill in, what it covers and what uses it; opening writes nothing", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  await screen.findByText(/^Ready ✓ · Covers: income tax ✓ · health ✓ · Used by: now/);
  expect(status(MCCALL.id)).toHaveTextContent(
    "Used by: now (2026 – 2030), the 2040 move (2040 onward), the home",
  );
  await vi.waitFor(() => expect(status(SULMONA.id)).toHaveTextContent(/^2 to fill in/));
  expect(status(SULMONA.id)).toHaveTextContent("Covers: health ✓ · inheritance ⚠");
  expect(status(SULMONA.id)).toHaveTextContent("Used by: nothing yet");
  expect(status(STUTTGART.id)).toHaveTextContent("Used by: the 2031 move (2031 – 2039)");
  expect(calls).toEqual([]);
});

test("a value filled in is stored as provided by you and leaves the count", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  await vi.waitFor(() => expect(status(SULMONA.id)).toHaveTextContent(/^2 to fill in/));
  const box = screen.getByLabelText("Sulmona, Italy: Inheritance allowance (1) (EUR)");
  expect(screen.getByText("franchigia (expected 1,000,000 EUR).")).toBeTruthy();
  fireEvent.change(box, { target: { value: "1000000" } });
  fireEvent.blur(box);
  const last = calls[calls.length - 1];
  const p = last.locations!.find((x) => x.id === SULMONA.id)!;
  const inh = p.inheritance as { exemptions: { exemption: unknown }[] };
  expect(inh.exemptions[0].exemption).toEqual({
    value: "1000000",
    source: `Provided by you, ${today}`,
    verified: today,
    todo: null,
  });
  await vi.waitFor(() => expect(status(SULMONA.id)).toHaveTextContent(/^1 to fill in/));
  // The filled box stays while you are on it; the table points to the library.
  expect(screen.getByLabelText("Sulmona, Italy: Inheritance allowance (1) (EUR)")).toBeTruthy();
  expect(screen.getByText(/A table of values: fill it in on your copy/)).toBeTruthy();
});

test("a place in use can't be removed; an unused one is removed with undo", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  const cards = screen.getAllByRole("button", { name: "Remove from this plan" });
  expect(cards[0]).toBeDisabled(); // McCall: now, a move, the home
  expect(
    screen.getByText(/In use: now \(2026 – 2030\).*the home\. Change those first\./),
  ).toBeTruthy();
  expect(cards[1]).toBeDisabled(); // Stuttgart: the 2031 move
  expect(cards[2]).toBeEnabled(); // Sulmona: unused
  fireEvent.click(cards[2]);
  expect(calls[calls.length - 1].locations!.map((p) => p.id)).toEqual([MCCALL.id, STUTTGART.id]);
  const toast = screen.getByRole("status");
  expect(toast).toHaveTextContent("Sulmona, Italy removed from this plan.");
  fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
  expect(calls[calls.length - 1].locations).toEqual(PLAN.locations);
  act(() => {
    vi.advanceTimersByTime(6000);
  });
});

test("library updates are shown for review: Apply replaces only those values, Keep mine hides them", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  const { unmount } = wrap(<Harness start={PLAN} calls={calls} />);
  const banner = await screen.findByRole("region", {
    name: "Library update for Stuttgart (copy), Germany",
  });
  expect(banner).toHaveTextContent("The library has newer values (1 changed).");
  fireEvent.click(within(banner).getByRole("button", { name: "Review update" }));
  expect(banner).toHaveTextContent("Health contribution rate (1): 0.034 → 0.036");
  expect(calls).toEqual([]); // reviewing changes nothing
  fireEvent.click(within(banner).getByRole("button", { name: "Keep mine" }));
  expect(screen.queryByRole("region", { name: /^Library update/ })).toBeNull();
  expect(calls).toEqual([]);
  unmount();
  // Keep mine lasts until the library changes again.
  wrap(<Harness start={PLAN} calls={calls} />);
  await screen.findAllByText(/Ready ✓/);
  expect(screen.queryByRole("region", { name: /^Library update/ })).toBeNull();
  localStorage.clear();
});

test("Apply takes the library's leaf and keeps the household's own entries", () => {
  const mine: LocationProfile = {
    ...OLD_STUTTGART,
    health: { ...OLD_STUTTGART.health!, childless: true },
    living_cost: { multiplier: "1.2", extra_annual: "0" },
  };
  const changes = libraryChanges(mine, STUTTGART);
  expect(changes.map((c) => c.path)).toEqual(["health.components[0].rate"]);
  const next = applyChanges(mine, changes);
  expect(next).toEqual({
    ...mine,
    health: { ...mine.health!, components: STUTTGART.health!.components },
  });
  // The same values written differently are not a change; nor is a value the library lacks.
  expect(libraryChanges(STUTTGART, STUTTGART)).toEqual([]);
  // A saved plan stores keys sorted; the library keeps the file's order: not a change.
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .reverse()
              .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
          )
        : v;
  expect(libraryChanges(sorted(MCCALL) as LocationProfile, MCCALL)).toEqual([]);
  expect(libraryChanges(SULMONA_GAPS, SULMONA)).toEqual([]);
});

test("Apply from the card replaces the plan's copy", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  const banner = await screen.findByRole("region", { name: /^Library update for Stuttgart/ });
  fireEvent.click(within(banner).getByRole("button", { name: "Review update" }));
  fireEvent.click(within(banner).getByRole("button", { name: "Apply" }));
  const p = calls[calls.length - 1].locations!.find((x) => x.id === STUTTGART.id)!;
  expect(p.health!.components).toEqual(STUTTGART.health!.components);
  expect(screen.queryByRole("region", { name: /^Library update/ })).toBeNull();
});

test("living costs are a percent, shown on the card when not 100%", async () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  expect(status(STUTTGART.id)).not.toHaveTextContent("Living costs");
  const box = screen.getByLabelText("Stuttgart (copy): living costs here vs your spending (%)");
  expect(box).toHaveValue(100);
  fireEvent.change(box, { target: { value: "120" } });
  fireEvent.blur(box);
  const p = calls[calls.length - 1].locations!.find((x) => x.id === STUTTGART.id)!;
  expect(p.living_cost!.multiplier).toBe("1.2");
  expect(status(STUTTGART.id)).toHaveTextContent("Living costs 120%");
});
