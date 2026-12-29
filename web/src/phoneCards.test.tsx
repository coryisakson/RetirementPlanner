// Results-pages review slice P-S10: on phones (≤ 640px) Compare, Locations, Ideas (levers) and
// Heirs show cards instead of wide tables. jsdom has no layout, so these check the markup the
// phone CSS relies on (a .stack-table with a data-label on every cell, or a card list) and pin
// the CSS rules themselves.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { expect, test } from "vitest";
import type { HeirResult, InheritanceResult, TimelineRow, VersionComparison } from "./api";
import { DEFAULT_STRATEGY } from "./api";
import { CapStrategyCompare, ComparisonTable } from "./ComparePage";
import InheritancePanel from "./InheritancePanel";
import { TimelineComparePanel, TimelineCostTable } from "./LocationPanel";
import { ComparePanel, EarlyClaimPanel, LeverCostTable, LeverPanel } from "./StrategyViews";
import css from "./styles.css?raw";
import { LEVERS, MCCALL, RESULT, SAMPLE, SULMONA, TIMELINES } from "./testFixtures";
import { fakeServer } from "./testServer";

const wrap = (node: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {node}
  </QueryClientProvider>
);

/** A phone card table: every data cell is captioned with its column's header text. */
function expectCards(table: HTMLElement) {
  expect(table).toHaveClass("stack-table");
  const heads = within(table)
    .getAllByRole("columnheader")
    .map((h) => h.textContent?.trim());
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(within(r).getAllByRole("rowheader")).toHaveLength(1);
    within(r)
      .getAllByRole("cell")
      .forEach((c, i) => {
        if ((c as HTMLTableCellElement).colSpan > 1) return;
        expect(c.getAttribute("data-label"), r.textContent ?? "").toBe(heads[i + 1]);
      });
  }
}

const COMPARISON: VersionComparison = {
  items: [],
  comparison: {
    columns: ["Plan A v1", "Plan A v2", "Plan B v1"],
    metrics: [
      {
        key: "lifetime_tax",
        label: "Lifetime income tax",
        unit: "usd",
        better: "lower",
        values: ["300000", "250000", "280000"],
        winners: [1],
        weight_key: null,
      },
    ],
    weights: {} as VersionComparison["comparison"]["weights"],
    overall: ["1", "0.5", "0.8"],
    overall_winner: 1,
    reason: "",
    method: "",
  },
};

test("Compare: versions side by side are one card per metric, each option named", () => {
  render(<ComparisonTable data={COMPARISON} />);
  const table = screen.getByRole("table", { name: "Scenario comparison" });
  expectCards(table);
  const best = within(table).getAllByRole("cell")[1]!;
  expect(best).toHaveAttribute("data-label", "Plan A v2");
  expect(best).toHaveTextContent("(best)");
});

test("Compare: ACA limits and two strategies are cards", async () => {
  fakeServer();
  const presets = [
    {
      key: "p",
      label: "Proportional",
      description: "",
      strategy: { ...DEFAULT_STRATEGY, withdrawal: { kind: "proportional" as const } },
      law: {},
    },
  ];
  render(wrap(<CapStrategyCompare scenario={SAMPLE} presets={presets} />));
  fireEvent.click(screen.getByRole("button", { name: "Compare ACA income limits" }));
  expectCards(await screen.findByRole("table", { name: "ACA income limit comparison" }));

  render(wrap(<ComparePanel scenario={SAMPLE} />));
  fireEvent.click(screen.getByRole("button", { name: "Compare strategies" }));
  expectCards(await screen.findByRole("table", { name: "Strategy comparison" }));
});

test("Ideas: each lever, each lever's costs and the early claim are cards", async () => {
  fakeServer();
  render(wrap(<LeverPanel scenario={SAMPLE} saved={null} />));
  fireEvent.click(screen.getByRole("button", { name: "Analyze levers" }));
  const levers = await screen.findByRole("table", { name: "Levers ranked" });
  expectCards(levers);
  // The card leads with the change and its saving.
  const first = within(levers).getAllByRole("row")[1]!;
  expect(within(first).getAllByRole("cell")[0]).toHaveAttribute(
    "data-label",
    "Lowers federal tax and cliff effects by",
  );

  const budget = {
    living: "50000",
    one_off: "0",
    inheritance_tax: "0",
    health_premiums: "6000",
    out_of_pocket: "2000",
    housing: "20000",
    local_costs: "0",
    spending_lines: "78000",
    income_taxes: "10000",
    total: "88000",
    property_tax: "0",
    wealth_tax: "0",
    health_abroad: "0",
    escrow: "0",
    escrow_property_tax: "0",
  };
  render(
    <LeverCostTable
      analysis={{
        ...LEVERS,
        baseline_budget: budget,
        rows: [{ ...LEVERS.rows[0], lifetime_budget: { ...budget, living: "45000" } }],
      }}
    />,
  );
  expectCards(screen.getByRole("table", { name: "Lifetime costs by lever" }));

  render(wrap(<EarlyClaimPanel scenario={SAMPLE} />));
  fireEvent.click(
    screen.getByRole("button", { name: "Compare: claim at 62 and reinvest vs spend directly" }),
  );
  expectCards(await screen.findByRole("table", { name: "Claim at 62 and reinvest vs baseline" }));
});

const budget = (living: string) => ({
  living,
  one_off: "0",
  inheritance_tax: "0",
  health_premiums: "0",
  out_of_pocket: "0",
  housing: "0",
  local_costs: "0",
  spending_lines: living,
  income_taxes: "0",
  total: living,
  property_tax: "0",
  wealth_tax: "0",
  health_abroad: "0",
  escrow: "0",
  escrow_property_tax: "0",
});

test("Locations: one card per timeline, cheapest first, blocked last", () => {
  const [mccall, sulmona] = TIMELINES.rows as [TimelineRow, TimelineRow];
  const rows: TimelineRow[] = [
    sulmona,
    { ...mccall, label: "Dear", lifetime_budget: budget("90000") },
    { ...mccall, label: "Cheap", lifetime_budget: budget("60000") },
  ];
  const { container } = render(<TimelineCostTable rows={rows} />);
  // The table is the wide-screen view; the phone shows the cards instead.
  expect(screen.getByRole("table", { name: "Lifetime costs by place" }).parentElement).toHaveClass(
    "has-phone-cards",
  );
  const cards = within(screen.getByRole("list", { name: "Lifetime costs by place" })).getAllByRole(
    "listitem",
  );
  expect(cards.map((c) => c.querySelector(".phone-card-title")?.textContent)).toEqual([
    "Cheap",
    "Dear",
    "Sulmona, Italy throughout (blocked)",
  ]);
  const cheap = within(cards[0]!);
  expect(cheap.getByText("Living").nextElementSibling).toHaveTextContent("$60,000");
  expect(cheap.getByText("Yearly costs").nextElementSibling).toHaveTextContent("$60,000");
  expect(container.querySelectorAll(".phone-cards dl")).toHaveLength(3);
});

test("Locations: the tax and health details are one card per timeline", async () => {
  fakeServer();
  render(wrap(<TimelineComparePanel scenario={{ ...SAMPLE, locations: [MCCALL, SULMONA] }} />));
  fireEvent.click(screen.getByRole("button", { name: "+ Add an option" }));
  fireEvent.change(screen.getByLabelText("Option B: move to"), { target: { value: SULMONA.id } });
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expectCards(await screen.findByRole("table", { name: "Details by place" }));
});

const heir = (id: string, name: string, net: string): HeirResult => ({
  heir_id: id,
  name,
  relationship: "child",
  received: net,
  debts: "0",
  estate_tax: "0",
  inheritance_tax: "0",
  income_tax: "0",
  net,
  accounts: [
    {
      account_id: "ira",
      account_name: "IRA",
      kind: "pretax",
      heir_id: id,
      share: net,
      value: net,
      rule: "ten_year_annual_rmd",
      rule_text: "10-year rule",
      policy: "even",
      growth_rate: "0.05",
      income_tax: "0",
      income_tax_nominal: "0",
      after_tax: net,
      basis_step_up: "0",
      schedule: [],
      candidates: {},
    },
  ],
});

const TWO_HEIRS: InheritanceResult = {
  events: [
    {
      year: 2055,
      decedents: ["spouse"],
      survivor: null,
      location_id: null,
      location_name: "",
      gross_estate: "1000000",
      debts: "0",
      to_spouse: "0",
      to_heirs: "1000000",
      estate_taxes: {},
      estate_tax: "0",
      inheritance_tax: "0",
      inheritance_tax_to_spouse: "0",
      local_lines: [
        {
          heir_id: "jordan",
          relationship: "child",
          tax_class: "A",
          received_local: "600000",
          exemption_local: "100000",
          taxable_local: "500000",
          rate: "0.04",
          tax_local: "0",
          tax: "0",
        },
      ],
      heirs: [heir("jordan", "Jordan", "600000"), heir("riley", "Riley", "400000")],
      blocked: [],
      notes: [],
      trace: [],
    },
  ],
  gross_estate: "1000000",
  debts: "0",
  estate_tax: "0",
  inheritance_tax: "0",
  heirs_income_tax: "0",
  tax_on_heirs: "0",
  net_to_heirs: "1000000",
  net_to_heirs_real: "1000000",
  by_heir: { jordan: "600000", riley: "400000" },
  policy: "even",
  method: "",
  blocked: [],
  notes: [],
};

test("Heirs: per-heir columns become per-heir cards; accounts and local tax are cards", () => {
  render(<InheritancePanel result={{ ...RESULT, inheritance: TWO_HEIRS }} real={false} />);
  const table = screen.getByRole("table", { name: "Inheritance waterfall" });
  expect(table).toHaveClass("has-heir-cards");
  expect(within(table).getAllByRole("columnheader", { name: /Jordan|Riley/ })).toHaveLength(2);
  for (const h of within(table).getAllByRole("columnheader", { name: /Jordan|Riley/ }))
    expect(h).toHaveClass("heir-col");
  const cards = within(screen.getByRole("list", { name: "Left to each heir" })).getAllByRole(
    "listitem",
  );
  expect(cards.map((c) => c.querySelector(".phone-card-title")?.textContent)).toEqual([
    "Jordan",
    "Riley",
  ]);
  expect(within(cards[1]!).getByText("= Left to heirs").nextElementSibling).toHaveTextContent(
    "$400,000",
  );
  expectCards(screen.getByRole("table", { name: "Inherited by Jordan" }));
  expectCards(screen.getByRole("table", { name: "Inheritance tax 2055" }));
});

test("Heirs: one heir needs no extra cards (All heirs is that heir)", () => {
  const one = {
    ...TWO_HEIRS,
    events: [{ ...TWO_HEIRS.events[0]!, heirs: [TWO_HEIRS.events[0]!.heirs[0]!] }],
  };
  render(<InheritancePanel result={{ ...RESULT, inheritance: one }} real={false} />);
  expect(screen.queryByRole("list", { name: "Left to each heir" })).toBeNull();
  expect(screen.getByRole("table", { name: "Inheritance waterfall" })).not.toHaveClass(
    "has-heir-cards",
  );
});

test("phone CSS: cards replace the wide tables at ≤ 640px and only there", () => {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  expect(bare).toMatch(/@media \(min-width: 641px\) \{\s*\.phone-cards \{\s*display: none;/);
  expect(bare).toMatch(
    /@media \(max-width: 640px\) \{[^@]*\.table-wrap\.has-phone-cards \{\s*display: none;/,
  );
  expect(bare).toMatch(/table\.has-heir-cards \.heir-col \{\s*display: none;/);
});
