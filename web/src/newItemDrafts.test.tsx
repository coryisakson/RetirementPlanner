// Input-screens slice I-S3 (input-screens.md §14, acceptance criterion 2): new items are drafts.
// Opening Add for an account, heir, mortgage, home, property, coverage, move or one-time cost and
// then pressing Cancel or Esc leaves the scenario byte-identical; required money fields start
// empty. Existing items keep live editing, with Delete / Done and an undo for the item. Saved plans
// are never rewritten (the engine side is pinned by tests/test_new_items_is3.py).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import BudgetMarketBar from "./BudgetMarketBar";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, SAMPLE, STUTTGART } from "./testFixtures";
import { fakeServer, legacyLanding, openTab } from "./testServer";

const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2060,
  location: MCCALL,
  locations: [STUTTGART, MCCALL],
  location_timeline: [],
  home: { value: "450000.00", location_id: MCCALL.id },
  properties: [
    {
      id: "lot",
      label: "Synthetic lot",
      location_id: MCCALL.id,
      value: "90000.00",
      growth: null,
      sold_year: null,
      rented: false,
    },
  ],
  estate: {
    ...SAMPLE.estate!,
    heirs: [
      {
        id: "heir-1",
        name: "Jo",
        relationship: "child",
        birth_date: "1999-05-01",
        income: "50000",
        filing_status: "single",
      },
    ],
    designations: [],
  },
  health: {
    ...SAMPLE.health!,
    coverage: [{ person: "taxpayer", kind: "employer", start_year: 2026, end_year: 2030 }],
  },
};

let calls: Scenario[] = [];

function FormHarness() {
  const [s, setS] = useState(PLAN);
  return (
    <ScenarioForm
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
    />
  );
}

function SpendingHarness() {
  const [s, setS] = useState(PLAN);
  return (
    <BudgetMarketBar
      planId={1}
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
      saved={PLAN}
      result={null}
      savedResult={null}
      real={false}
    />
  );
}

function wrap(node: React.ReactNode) {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  legacyLanding();
  calls = [];
});
afterEach(() => vi.restoreAllMocks());

/** Each new item: the tab, how to open its draft, the draft's title, and a required money field
 * that must start empty (null when the draft has none). */
const NEW_ITEMS: [string, () => void, string, RegExp | null][] = [
  [
    "Accounts and 401(k)s",
    () => fireEvent.change(screen.getByLabelText("Add account"), { target: { value: "taxable" } }),
    "New account",
    /^Balance/,
  ],
  [
    "Estate and heirs",
    () => fireEvent.click(screen.getByRole("button", { name: "Add heir" })),
    "New heir",
    /^Other income/,
  ],
  [
    "Health and cliffs",
    () => fireEvent.click(screen.getByRole("button", { name: "Add coverage" })),
    "New coverage",
    /^Benchmark SLCSP premium/,
  ],
  [
    "Mortgage and housing",
    () => fireEvent.click(screen.getByRole("button", { name: "Add a mortgage" })),
    "New mortgage",
    /^Balance owed/,
  ],
  [
    "Mortgage and housing",
    () => fireEvent.click(screen.getByRole("button", { name: "Add a property" })),
    "New property",
    /^Property 2 value/,
  ],
  [
    "Where you live",
    () => fireEvent.click(screen.getByRole("button", { name: "Add a move" })),
    "Add a move",
    null,
  ],
];

test("Add then Cancel, Esc or Close leaves the scenario byte-identical, for every new item", () => {
  wrap(<FormHarness />);
  for (const [tab, open, title, money] of NEW_ITEMS) {
    openTab(tab);
    for (const close of ["Cancel", "Escape", "Close"]) {
      open();
      const draft = screen.getByRole("dialog", { name: title });
      if (money) {
        const box = within(draft).getByLabelText(money);
        expect(box, `${title} starts empty`).toHaveValue(null);
        fireEvent.change(box, { target: { value: "1234" } });
      }
      if (close === "Escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      else fireEvent.click(within(draft).getByRole("button", { name: close }));
      expect(screen.queryByRole("dialog"), `${title} ${close}`).toBeNull();
    }
  }
  expect(calls).toEqual([]);
});

test("a new home is a draft too: empty value, nothing written on Cancel", () => {
  wrap(<FormHarnessWithoutHome />);
  openTab("Mortgage and housing");
  fireEvent.click(screen.getByRole("button", { name: "Add a home" }));
  const draft = screen.getByRole("dialog", { name: "New home" });
  expect(within(draft).getByLabelText(/^Home value/)).toHaveValue(null);
  expect(within(draft).getByRole("button", { name: "Add home" })).toBeDisabled();
  fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
  expect(calls).toEqual([]);
});

function FormHarnessWithoutHome() {
  const [s, setS] = useState<Scenario>({ ...PLAN, home: null });
  return (
    <ScenarioForm
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
    />
  );
}

test("a one-time cost is a draft: empty amount, nothing written on Cancel or Esc", () => {
  wrap(<SpendingHarness />);
  const toggle = screen.getByRole("button", { name: /Budget and Market/ });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  const group = screen.getByRole("group", { name: "One-time spending items" });
  for (const close of ["Cancel", "Escape"]) {
    fireEvent.click(within(group).getByRole("button", { name: "Add item" }));
    const draft = within(group).getByRole("dialog", { name: "New item" });
    const amount = within(draft).getByLabelText(/^Amount of item/);
    expect(amount).toHaveValue(null);
    fireEvent.change(amount, { target: { value: "5000" } });
    if (close === "Escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    else fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
  }
  expect(calls).toEqual([]);
});

test("opening an existing item and pressing Done writes nothing; undo restores it exactly", () => {
  wrap(<FormHarness />);
  for (const [tab, name] of [
    ["Accounts and 401(k)s", "Savings"],
    ["Estate and heirs", "Jo"],
    ["Mortgage and housing", "Synthetic lot"],
  ]) {
    openTab(tab);
    fireEvent.click(screen.getByRole("button", { name: `Edit ${name}` }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(calls).toEqual([]);

  openTab("Estate and heirs");
  fireEvent.click(screen.getByRole("button", { name: "Edit Jo" }));
  fireEvent.change(screen.getByLabelText(/^Other income/), { target: { value: "70000" } });
  expect(calls.at(-1)!.estate!.heirs[0].income).toBe("70000");
  fireEvent.click(screen.getByRole("button", { name: "Undo changes to this heir" }));
  // (Any estate write fills the estate's own defaults; the heir itself is back exactly.)
  expect(calls.at(-1)!.estate!.heirs).toEqual(PLAN.estate!.heirs);
});
