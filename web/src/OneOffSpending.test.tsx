import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OneOffSpending, Scenario, YearRow } from "./api";
import { mergeRepeat, repeatItems } from "./OneOffSpending";
import ProjectionPage from "./ProjectionPage";
import { spendingSplit } from "./SpendingSplit";
import { RESULT, SAMPLE } from "./testFixtures";
import { SAVE_BUTTON, fakeServer, legacyLanding, openDrawer, openTab } from "./testServer";
import SpendingTab from "./SpendingTab";
import YearTable from "./YearTable";

// Plan 8's real shape: 30 items, 2027 "30000.00" growing 2.5% a year to 2056 "61392.22", blank labels.
const PLAN8_ITEMS: OneOffSpending[] = Array.from({ length: 30 }, (_, i) => ({
  year: 2027 + i,
  amount: (Math.round(3_000_000 * 1.025 ** i) / 100).toFixed(2),
  label: "",
}));

function withItems(one_off: OneOffSpending[] | undefined): Scenario {
  const spending = { ...SAMPLE.spending, one_off };
  if (one_off === undefined) delete spending.one_off;
  // No end year: the plan runs to the last life expectancy (2065), so the helper's years fit.
  return { ...SAMPLE, start_year: 2027, end_year: null, spending };
}

let latest: Scenario | null = null;

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  const onChange = (s: Scenario) => {
    latest = s;
    setScenario(s);
  };
  return <SpendingTab scenario={scenario} onChange={onChange} />;
}

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function openSpending(initial: Scenario) {
  latest = null;
  fakeServer(); // the locations tab queries the location library
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  return screen.getByRole("group", { name: "One-time spending items" });
}

const rows = (group: HTMLElement) =>
  within(group).queryByRole("table", { name: "One-time spending items" })
    ? within(within(group).getByRole("table")).getAllByRole("row").slice(1)
    : [];

test("plan 8's items match the repeat helper at 2.5% (fixture check)", () => {
  expect(PLAN8_ITEMS[0].amount).toBe("30000.00");
  expect(PLAN8_ITEMS[29]).toEqual({ year: 2056, amount: "61392.22", label: "" });
  expect(repeatItems(2027, 2056, 30000, 0.025)).toEqual(PLAN8_ITEMS);
});

test("repeat helper: one row per year, growth compounding from the first amount", () => {
  expect(repeatItems(2060, 2062, 10000, 0.03)).toEqual([
    { year: 2060, amount: "10000.00", label: "" },
    { year: 2061, amount: "10300.00", label: "" },
    { year: 2062, amount: "10609.00", label: "" },
  ]);
  expect(repeatItems(2030, 2030, 500, 0.1, "roof")).toEqual([
    { year: 2030, amount: "500.00", label: "roof" },
  ]);
  expect(repeatItems(2031, 2030, 500, 0)).toEqual([]);
});

test("mergeRepeat skips years that already have an item and never overwrites", () => {
  const existing = [{ year: 2061, amount: "1.00", label: "keep" }];
  const { items, skipped } = mergeRepeat(existing, repeatItems(2060, 2062, 10000, 0.03));
  expect(skipped).toEqual([2061]);
  expect(items).toEqual([
    { year: 2061, amount: "1.00", label: "keep" },
    { year: 2060, amount: "10000.00", label: "" },
    { year: 2062, amount: "10609.00", label: "" },
  ]);
});

test("the Spending tab lists plan 8's items with blank labels, without rewriting them", () => {
  const group = openSpending(withItems(PLAN8_ITEMS));
  expect(rows(group)).toHaveLength(30);
  expect(rows(group)[0]).toHaveTextContent("2027—$30,000");
  expect(rows(group)[29]).toHaveTextContent("2056—$61,392");
  openDrawer("One-time item (2027)");
  expect(within(group).getByLabelText("Year of item 1")).toHaveValue(2027);
  expect(within(group).getByLabelText("Amount of item 1")).toHaveValue(30000);
  expect(within(group).getByLabelText("Label of item 1")).toHaveValue("");
  openDrawer("One-time item (2056)");
  expect(within(group).getByLabelText("Year of item 30")).toHaveValue(2056);
  expect(within(group).getByLabelText("Amount of item 30")).toHaveValue(61392.22);
  expect(within(group).getByText(/30 items, \$1,317,081 in total/)).toBeInTheDocument();
  expect(latest).toBeNull();
});

test("missing or empty one_off renders an empty list and writes nothing", () => {
  for (const one_off of [undefined, []]) {
    const group = openSpending(withItems(one_off));
    expect(within(group).getByText("No one-time items.")).toBeInTheDocument();
    expect(rows(group)).toHaveLength(0);
    expect(latest).toBeNull();
    document.body.innerHTML = "";
  }
});

test("add, edit and remove rows; a scenario without one_off gains it only on add", () => {
  const group = openSpending(withItems(undefined));
  const addButton = () => within(group).getAllByRole("button", { name: "Add item" })[0];
  const draft = () => within(group).getByRole("dialog", { name: "New item" });
  fireEvent.click(addButton());
  // A draft: the amount starts empty and nothing is written until Add.
  expect(within(draft()).getByLabelText("Amount of item 1")).toHaveValue(null);
  expect(within(draft()).getByRole("button", { name: "Add item" })).toBeDisabled();
  expect(latest).toBeNull();
  fireEvent.change(within(group).getByLabelText("Amount of item 1"), {
    target: { value: "12500.50" },
  });
  fireEvent.change(within(group).getByLabelText("Label of item 1"), { target: { value: "Car" } });
  expect(latest).toBeNull();
  fireEvent.click(within(draft()).getByRole("button", { name: "Add item" }));
  expect(latest!.spending.one_off).toEqual([
    { year: 2027, amount: "12500.50", label: "Car", todays_dollars: true },
  ]);
  fireEvent.click(addButton());
  fireEvent.change(within(group).getByLabelText("Year of item 2"), { target: { value: "2031" } });
  fireEvent.change(within(group).getByLabelText("Amount of item 2"), { target: { value: "0" } });
  fireEvent.click(within(draft()).getByRole("button", { name: "Add item" }));
  expect(latest!.spending.one_off).toEqual([
    { year: 2027, amount: "12500.50", label: "Car", todays_dollars: true },
    { year: 2031, amount: "0", label: "", todays_dollars: true },
  ]);
  openDrawer("Car (2027)");
  fireEvent.click(within(group).getByRole("button", { name: "Delete item" }));
  expect(latest!.spending.one_off).toEqual([
    { year: 2031, amount: "0", label: "", todays_dollars: true },
  ]);
  // Nothing else in the scenario changed.
  expect({ ...latest!, spending: { ...latest!.spending, one_off: undefined } }).toEqual({
    ...withItems(undefined),
    spending: { ...withItems(undefined).spending, one_off: undefined },
  });
});

test("repeat helper form adds rows and reports skipped duplicate years", () => {
  const group = openSpending(withItems([{ year: 2061, amount: "500.00", label: "" }]));
  const helper = within(group).getByRole("group", { name: "Repeat an item" });
  const set = (label: string, value: string) =>
    fireEvent.change(within(helper).getByLabelText(label), { target: { value } });
  const add = within(helper).getByRole("button", { name: "Add one item per year" });
  set("First-year amount (that year's dollars)", "");
  expect(add).toBeDisabled();
  set("Start year", "2060");
  set("End year", "2062");
  set("First-year amount (that year's dollars)", "10000");
  set("Yearly growth (%)", "3");
  fireEvent.click(add);
  expect(latest!.spending.one_off).toEqual([
    { year: 2061, amount: "500.00", label: "" },
    { year: 2060, amount: "10000.00", label: "" },
    { year: 2062, amount: "10609.00", label: "" },
  ]);
  expect(within(helper).getByRole("status")).toHaveTextContent(
    "Added 2 items; skipped 2061 (already has an item",
  );
  // Again: every year is taken now, nothing changes.
  const before = latest;
  fireEvent.click(add);
  expect(latest).toBe(before);
  expect(within(helper).getByRole("status")).toHaveTextContent(
    "Added 0 items; skipped 2060, 2061, 2062",
  );
  set("End year", "2059");
  expect(within(helper).getByRole("status")).toHaveTextContent("end year is before the start");
});

test("save round-trip: an edited amount is the only change in the new version", async () => {
  const server = fakeServer();
  const initial = withItems(PLAN8_ITEMS);
  server.addPlan("Plan 8", initial);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Spending");
  const group = screen.getByRole("group", { name: "One-time spending items" });
  openDrawer("One-time item (2029)");
  fireEvent.change(within(group).getByLabelText("Amount of item 3"), {
    target: { value: "40000.00" },
  });
  fireEvent.click(screen.getByRole("button", SAVE_BUTTON));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  const saved = server.plans.get(1)!.scenarios.get(2)!;
  const expected = PLAN8_ITEMS.map((o, i) => (i === 2 ? { ...o, amount: "40000.00" } : o));
  expect(saved.spending.one_off).toEqual(expected);
  expect({ ...saved, spending: { ...saved.spending, one_off: PLAN8_ITEMS } }).toEqual(initial);
});

// A year row whose spending is base + one-time + living costs + housing, as run.py builds it.
function spendingRow(oneOff: string): YearRow {
  const base = RESULT.rows[0];
  return {
    ...base,
    year: 2027,
    base_spending: "105000.00",
    housing_cost: "12000.00",
    inheritance_tax_paid: "0",
    spending_rule: "fixed",
    spending: (105000 + Number(oneOff) + 12000 + 2500).toFixed(2),
    trace: [
      ...base.trace.filter((t) => t.step !== "spending"),
      {
        step: "spending",
        description: "Spending need",
        rules: {},
        lines: { indexed_spending: "105000.00", one_off: oneOff, spending: "" },
      },
      {
        step: "living_cost",
        description: "Living costs",
        rules: {},
        lines: { multiplier: "1.02", baseline_change: "2100", extra: "400", spending: "" },
      },
    ],
  };
}

test("spendingSplit reads base, one-time, housing and leaves living costs as the remainder", () => {
  expect(spendingSplit(spendingRow("30000.00"))).toEqual({
    base: 105000,
    oneTime: 30000,
    inheritanceTax: 0,
    housing: 12000,
    outOfPocket: 0,
    enteredPremiums: 0,
    living: 2500,
    total: 149500,
  });
  expect(spendingSplit(spendingRow("0")).oneTime).toBe(0);
});

test("Show math panel shows the spending split for a year with a one-time item", () => {
  render(<YearTable rows={[spendingRow("30000.00")]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2027" }));
  const dl = screen.getByLabelText("Spending 2027");
  expect(dl).toHaveTextContent(/base\$105,000/);
  expect(dl).toHaveTextContent(/one-time items\$30,000/);
  expect(dl).toHaveTextContent(/living costs \(location\)\$2,500/);
  expect(dl).toHaveTextContent(/Housing\$12,000/);
  expect(dl).toHaveTextContent(/total spending need\$149,500/);
});

test("Add item opens a draft in the next year; Duplicate copies it to the next year", () => {
  const group = openSpending(withItems([{ year: 2030, amount: "9000", label: "Roof" }]));
  fireEvent.click(within(group).getByRole("button", { name: "Add item" }));
  const draft = within(group).getByRole("dialog", { name: "New item" });
  expect(within(draft).getByLabelText("Year of item 2")).toHaveValue(2031);
  fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
  expect(latest).toBeNull();
  fireEvent.click(within(group).getByRole("button", { name: "Duplicate Roof (2030)" }));
  expect(latest!.spending.one_off!.at(-1)).toEqual({ year: 2031, amount: "9000", label: "Roof" });
});

test("a saved item keeps its nominal meaning until the box is ticked", () => {
  const group = openSpending(withItems([{ year: 2030, amount: "9000", label: "Roof" }]));
  openDrawer("Roof (2030)");
  const box = within(group).getByRole("checkbox", { name: /today's dollars/ });
  expect(box).not.toBeChecked();
  expect(latest).toBeNull();
  fireEvent.click(box);
  expect(latest!.spending.one_off).toEqual([
    { year: 2030, amount: "9000", label: "Roof", todays_dollars: true },
  ]);
});
