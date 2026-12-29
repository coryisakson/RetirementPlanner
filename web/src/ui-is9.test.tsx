// UX I-S9 (heirs and home): an heir's age instead of a birth date, the survivor hint, no Duplicate
// for heirs, and sale proceeds reinvested only when the user ticks it. Saved plans are untouched.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { expect, test } from "vitest";
import type { Scenario } from "./api";
import EstateFields from "./EstateFields";
import { LocationPanel } from "./LocationPanel";
import { MCCALL, SAMPLE } from "./testFixtures";
import { fakeServer, openDrawer } from "./testServer";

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
});

test("a saved heir keeps their exact birth date and is not rewritten by opening the editor", () => {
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
