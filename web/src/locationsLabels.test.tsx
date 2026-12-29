// L-S2 (locations-ui.md): plain labels wherever places appear. No value paths outside the JSON
// editor; "move", "place" and "where you live" instead of segment, profile and timeline (help
// bodies excepted); place cards named by place and country; the last move runs "onward".
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import { locationsSummary, LocationsSection, TimelineComparePanel } from "./LocationPanel";
import { placeUses } from "./PlaceCard";
import LocationsPage from "./LocationsPage";
import { blockedLabel, countryName, placeTitle, valueLabel } from "./placeLabels";
import PlanSummary from "./PlanSummary";
import { MCCALL, SAMPLE, STUTTGART, SULMONA } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.restoreAllMocks());

const CODE = /[a-z_]+(\.[a-z_]+|\[\d+\])+/;
const OLD_WORDS = /\b(segments?|profiles?|timelines?)\b/i;

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const PLAN: Scenario = {
  ...SAMPLE,
  locations: [MCCALL, SULMONA, STUTTGART],
  location_timeline: [
    { location_id: "us-id-mccall", start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2035 },
  ],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.0957" } },
};

/** What a person sees or hears: text and accessible names, without the help bodies. */
function visible(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".explainer").forEach((e) => e.remove());
  const names = [...copy.querySelectorAll("[aria-label],[title]")].map(
    (e) => `${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("title") ?? ""}`,
  );
  return [copy.textContent ?? "", ...names].join("\n");
}

test("value labels match the engine's table, with list items counted from 1", () => {
  expect(valueLabel("local_tax.surcharges[0].rate")).toBe("Income tax surcharge rate (1)");
  expect(valueLabel("location:it-sulmona.inheritance.bands")).toBe("Inheritance tax bands");
  expect(valueLabel("local_tax.income.capital_gains.share")).toBe("Share of capital gains taxed");
  expect(valueLabel("local_tax.something_new[2].odd_value")).toBe("Odd value");
  expect(blockedLabel("location:it-sulmona.inheritance.bands (2040)", [SULMONA])).toBe(
    "Sulmona, Italy: Inheritance tax bands (2040)",
  );
  expect(blockedLabel("location:gone.health.minimum_annual", [])).toBe(
    "A place: Yearly health cost per person",
  );
});

test("place titles use the country's name and never repeat it", () => {
  expect(countryName("DE")).toBe("Germany");
  expect(placeTitle({ ...STUTTGART, name: "Stuttgart, Germany" })).toBe("Stuttgart, Germany");
  expect(placeTitle(MCCALL)).toBe("McCall, Idaho, United States");
  expect(placeTitle(STUTTGART)).not.toMatch(/\(DE|EUR\)/);
});

test("the last move reads onward in the list summary and card summary; FEIE only when claimed", () => {
  expect(locationsSummary(PLAN)).toBe(
    "3 places; McCall, Idaho from 2026, then Stuttgart (copy) from 2035 onward",
  );
  // L-S5: the card says what uses the place; the last move still reads "onward".
  expect(placeUses(PLAN, STUTTGART.id)).toEqual(["the 2035 move (2035 onward)"]);
  expect(placeUses(PLAN, SULMONA.id)).toEqual([]);
});

test("the Where you live tab shows no codes and none of the old words", () => {
  fakeServer();
  const { container } = wrap(<LocationsSection scenario={PLAN} onChange={() => {}} />);
  const text = visible(container);
  expect(text).not.toMatch(CODE);
  expect(text).not.toMatch(OLD_WORDS);
  expect(text).not.toMatch(/end of plan|-end\b|9999/);
  expect(screen.getByRole("button", { name: "Stuttgart (copy), Germany" })).toBeTruthy();
  const moves = screen.getByRole("list", { name: "Where you live, year by year" });
  expect(within(moves).getByText("2035 onward")).toBeTruthy();
});

test("the places library shows labels, not paths, and no old words outside the JSON editor", async () => {
  fakeServer();
  const { container } = wrap(<LocationsPage route={{ plan: null, edit: null }} />);
  await screen.findByText("To fill in: Income tax rates (table 1)");
  for (const d of container.querySelectorAll("details")) d.open = true;
  const text = visible(container);
  expect(text).not.toMatch(CODE);
  expect(text).not.toMatch(OLD_WORDS);
  expect(screen.getByText("Income tax surcharge rate (1)")).toBeTruthy();
  expect(screen.getByRole("heading", { name: /^Sulmona, Italy/ })).toBeTruthy();
});

test("the comparison names blocked values in words and uses no old words", async () => {
  fakeServer();
  const { container } = wrap(<TimelineComparePanel scenario={PLAN} />);
  fireEvent.click(screen.getByRole("button", { name: "+ Add an option" }));
  fireEvent.change(screen.getByLabelText("Option B: move to"), { target: { value: SULMONA.id } });
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  await screen.findByRole("table", { name: "Details by place" });
  const text = visible(container);
  expect(text).not.toMatch(CODE);
  expect(text).not.toMatch(OLD_WORDS);
});

test("Review lists where you live with an onward last row", () => {
  render(<PlanSummary scenario={PLAN} onOpenInput={() => {}} />);
  const table = screen.getByRole("table", { name: "Where you live" });
  expect(within(table).getByText("onward")).toBeTruthy();
  expect(visible(table)).not.toMatch(OLD_WORDS);
});
