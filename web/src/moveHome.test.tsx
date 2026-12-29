// Locations slice L-S4 (locations-ui.md §2.2, §2.8): moving and the home. A move away from the
// home asks Keep / Sell in the move year; Keep (the default) writes nothing, Sell sets the home's
// sale year and the proceeds are spent unless "Put the money into" is ticked. "Rent it out" waits
// on D-L4 and is absent. User actions only: opening a saved plan writes nothing, and the engine is
// untouched (tests/test_locations_ls1.py pins the sample's projection).
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";
import type { HomePlan, Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, SAMPLE, STUTTGART } from "./testFixtures";
import { fakeServer, openTab } from "./testServer";

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const HOME: HomePlan = { value: "500000.00", location_id: MCCALL.id };

const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2060,
  location: MCCALL,
  locations: [MCCALL, STUTTGART],
  location_timeline: [],
  assumptions: { ...SAMPLE.assumptions, fx: { EUR: "1.08" } },
  domicile_state_id: null,
  home: HOME,
};

const MOVED: Scenario = {
  ...PLAN,
  location_timeline: [
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2031 },
    { location_id: MCCALL.id, start_year: 2040 },
  ],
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

function addMove(place: string, year: string) {
  fireEvent.click(screen.getByRole("button", { name: "Add a move" }));
  fireEvent.change(screen.getByRole("combobox", { name: "New move place" }), {
    target: { value: place },
  });
  const y = screen.getByRole("textbox", { name: "New move start year" });
  fireEvent.change(y, { target: { value: year } });
  fireEvent.blur(y);
}

const homeQuestion = () =>
  screen.getByRole("group", { name: "Your home in McCall, Idaho when you move" });

test("a move away from the home asks Keep or Sell; Keep is the default and writes nothing", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  addMove(STUTTGART.id, "2031");
  const q = homeQuestion();
  expect(
    within(q).getByRole("radio", { name: /^Keep it \(property tax still charged/ }),
  ).toBeChecked();
  expect(within(q).getByRole("radio", { name: "Sell it in 2031" })).not.toBeChecked();
  // Rent it out waits on D-L4: absent, not disabled.
  expect(within(q).queryByText(/rent/i)).toBeNull();
  // The honest housing line for the new place.
  expect(screen.getByText(/Rent at the new place is counted in your spending/)).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Add move" }));
  expect(calls.at(-1)!.home).toEqual(HOME);
  expect(
    within(rows()).getByText(
      "Home in McCall, Idaho: kept (property tax still charged while you're away)",
    ),
  ).toBeTruthy();
});

test("Sell sets the sale year to the move year; the money is spent unless it is put into an account", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  addMove(STUTTGART.id, "2031");
  fireEvent.click(within(homeQuestion()).getByRole("radio", { name: "Sell it in 2031" }));
  const into = screen.getByRole("checkbox", { name: "Put the money into an account" });
  expect(into).not.toBeChecked();
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Add move" }));
  expect(calls.at(-1)!.home).toEqual({ ...HOME, sold_year: 2031, sale_proceeds_to: null });
  expect(within(rows()).getByText("Home in McCall, Idaho: sold in 2031, money spent")).toBeTruthy();
});

test("ticking Put the money into reinvests in the chosen account", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={PLAN} calls={calls} />);
  addMove(STUTTGART.id, "2031");
  fireEvent.click(within(homeQuestion()).getByRole("radio", { name: "Sell it in 2031" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Put the money into an account" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Account for the sale money" }), {
    target: { value: "cash" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add move" }));
  expect(calls.at(-1)!.home).toEqual({ ...HOME, sold_year: 2031, sale_proceeds_to: "cash" });
  expect(
    within(rows()).getByText("Home in McCall, Idaho: sold in 2031, money into Savings"),
  ).toBeTruthy();
});

test("no home, or a move to the home's own place: no home question", () => {
  fakeServer();
  wrap(<Harness start={{ ...PLAN, home: null }} calls={[]} />);
  addMove(STUTTGART.id, "2031");
  expect(screen.queryByRole("group", { name: /Your home in/ })).toBeNull();
});

test("a move back to the home's place asks nothing and has no home line", () => {
  fakeServer();
  wrap(
    <Harness
      start={{ ...MOVED, location_timeline: MOVED.location_timeline!.slice(0, 2) }}
      calls={[]}
    />,
  );
  addMove(MCCALL.id, "2040");
  expect(screen.queryByRole("group", { name: /Your home in/ })).toBeNull();
});

test("on an existing move, Sell and Keep apply at once and the sale follows the move year", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={MOVED} calls={calls} />);
  expect(calls).toEqual([]);
  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2031:/ }));
  fireEvent.click(within(homeQuestion()).getByRole("radio", { name: "Sell it in 2031" }));
  expect(calls.at(-1)!.home!.sold_year).toBe(2031);
  const y = screen.getByRole("textbox", { name: "Move 2 start year" });
  fireEvent.change(y, { target: { value: "2033" } });
  fireEvent.blur(y);
  expect(calls.at(-1)!.location_timeline![1].start_year).toBe(2033);
  expect(calls.at(-1)!.home!.sold_year).toBe(2033);
  fireEvent.click(within(homeQuestion()).getByRole("radio", { name: /^Keep it/ }));
  expect(calls.at(-1)!.home!.sold_year).toBeNull();
});

test("a sale set elsewhere for a later year keeps Keep checked and is named", () => {
  fakeServer();
  wrap(<Harness start={{ ...MOVED, home: { ...HOME, sold_year: 2036 } }} calls={[]} />);
  expect(
    within(rows()).getByText(
      "Home in McCall, Idaho: kept until its sale in 2036 (property tax still charged while you're away)",
    ),
  ).toBeTruthy();
  fireEvent.click(within(rows()).getByRole("button", { name: /^Move in 2031:/ }));
  expect(
    within(homeQuestion()).getByRole("radio", { name: /^Keep it until its sale in 2036/ }),
  ).toBeChecked();
});

test("the Home card says where the home is, when you live there and when you live elsewhere", () => {
  fakeServer();
  const calls: Scenario[] = [];
  wrap(<Harness start={MOVED} calls={calls} />);
  const where = screen.getByRole("combobox", { name: "Where is the home?" });
  expect(where).toHaveValue(MCCALL.id);
  expect(screen.getByText("You live here 2026 – 2030, 2040 onward.")).toBeTruthy();
  expect(
    screen.getByText(
      "2031 – 2039 you live in Stuttgart (copy): McCall, Idaho property tax is still charged.",
    ),
  ).toBeTruthy();
  expect(calls).toEqual([]);
});

test("no elsewhere line when the home is sold in the move year or you never leave", () => {
  fakeServer();
  const { unmount } = wrap(
    <Harness start={{ ...MOVED, home: { ...HOME, sold_year: 2031 } }} calls={[]} />,
  );
  expect(screen.queryByText(/you live in Stuttgart \(copy\): McCall/)).toBeNull();
  unmount();
  wrap(<Harness start={PLAN} calls={[]} />);
  expect(screen.getByText("You live here 2026 onward.")).toBeTruthy();
  expect(screen.queryByText(/property tax is still charged/)).toBeNull();
});

test("on the plan page, Sell it on your move opens the Where you live tab", () => {
  fakeServer();
  function Own() {
    const [s, setS] = useState(MOVED);
    return <ScenarioForm scenario={s} onChange={setS} />;
  }
  wrap(<Own />);
  openTab("Mortgage and housing");
  fireEvent.click(screen.getByRole("button", { name: "Sell it on your move ›" }));
  expect(screen.getByRole("tab", { name: /^Where you live/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
