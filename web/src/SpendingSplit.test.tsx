import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { HealthPremiums, YearRow } from "./api";
import { spendingSplit } from "./SpendingSplit";
import { RESULT } from "./testFixtures";
import YearTable from "./YearTable";

const NO_PREMIUMS: HealthPremiums = {
  aca_gross: "0",
  aca_credit: "0",
  aca_net: "0",
  medicare_part_b: "0",
  irmaa: "0",
  employer: "0",
  extra: "0",
  computed: "0",
  total: "0",
};

// major-costs.md §2.3: sample plan, no location timeline, spending = base + health costs entered.
function healthRow(
  over: Partial<YearRow> & { oop?: number; employer?: number } = {},
  base = 105000,
): YearRow {
  const { oop = 0, employer = 0, ...rest } = over;
  const first = RESULT.rows[0];
  return {
    ...first,
    year: 2026,
    base_spending: String(base),
    housing_cost: "0",
    inheritance_tax_paid: "0",
    spending_rule: "fixed",
    out_of_pocket: String(oop),
    health_premiums: { ...NO_PREMIUMS, employer: String(employer), total: String(employer) },
    spending: (base + oop + employer).toFixed(2),
    trace: [
      ...first.trace.filter((t) => t.step !== "spending" && t.step !== "living_cost"),
      {
        step: "spending",
        description: "Spending need",
        rules: {},
        lines: { indexed_spending: String(base), one_off: "0", spending: "" },
      },
    ],
    ...rest,
  };
}

function open(row: YearRow) {
  render(<YearTable rows={[row]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: `Show math for ${row.year}` }));
  return screen.getByLabelText(`Spending ${row.year}`);
}

test("H2: $10,000 out-of-pocket is labelled medical, with no location line", () => {
  const row = healthRow({ oop: 10000 });
  expect(spendingSplit(row).living).toBe(0);
  const dl = open(row);
  expect(dl).toHaveTextContent(/Out-of-pocket medical\$10,000/);
  expect(dl).not.toHaveTextContent(/living costs \(location\)/);
  expect(dl).toHaveTextContent(/total spending need\$115,000/);
});

test("H2 variant: an entered employer premium is its own line, not a location cost", () => {
  const row = healthRow({ employer: 3000 });
  const dl = open(row);
  expect(dl).toHaveTextContent(/Health premiums you entered\$3,000/);
  expect(dl).not.toHaveTextContent(/living costs \(location\)/);
});

test("living costs (location) come only from the living_cost trace entry", () => {
  const row = healthRow({ oop: 10000 });
  row.spending = (105000 + 10000 + 2500 + 400).toFixed(2);
  row.trace = [
    ...row.trace,
    {
      step: "living_cost",
      description: "Living costs",
      rules: {},
      lines: { multiplier: "1.02", baseline_change: "2500", extra: "400", spending: "" },
    },
  ];
  expect(spendingSplit(row).living).toBe(2900);
  expect(open(row)).toHaveTextContent(/living costs \(location\)\$2,900/);
});

test("the year detail lists each health figure in a Health care fold", () => {
  const row = healthRow({
    oop: 1450,
    employer: 0,
    local_health_cost: "600",
    health_premiums: {
      ...NO_PREMIUMS,
      aca_gross: "12000",
      aca_credit: "2590",
      aca_net: "9410",
      medicare_part_b: "4120",
      irmaa: "800",
      extra: "700",
      computed: "14330",
      total: "15030",
    },
  });
  render(<YearTable rows={[row]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  const dl = screen.getByLabelText("Health care 2026");
  expect(dl).toHaveTextContent(/ACA premium, after \$2,590 credit\$9,410/);
  expect(dl).toHaveTextContent(/Medicare Part B\$4,120/);
  expect(dl).toHaveTextContent(/IRMAA surcharge\$800/);
  expect(dl).toHaveTextContent(/Premiums you entered\$700/);
  expect(dl).toHaveTextContent(/Out-of-pocket medical\$1,450/);
  expect(dl).toHaveTextContent(/Health care abroad\$600/);
  expect(within(dl).getByText("Health care total").nextSibling).toHaveTextContent("$17,080");
});

test("the Housing fold shows mortgage and escrow from row fields", () => {
  const row = healthRow({
    housing_cost: "20000",
    mortgage: { interest: "6000", principal: "9000", payoff: "0", end_balance: "150000" },
  });
  render(<YearTable rows={[row]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  const dl = screen.getByLabelText("Housing 2026");
  expect(dl).toHaveTextContent(/Mortgage interest\$6,000/);
  expect(dl).toHaveTextContent(/Mortgage principal\$9,000/);
  expect(dl).toHaveTextContent(/Escrow\$5,000/);
  expect(dl).toHaveTextContent(/Housing total\$20,000/);
});

test("the Health care fold's Not entered note uses plain phase labels, not engine keys", () => {
  const row = healthRow({
    health_not_entered: ["taxpayer working premium", "spouse before_65 premium"],
  });
  render(<YearTable rows={[row]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  const note = screen.getByText(/Not entered, counted as \$0/);
  expect(note).toHaveTextContent("taxpayer, while working: premium");
  expect(note).toHaveTextContent("spouse, retired before 65: premium");
  expect(note).not.toHaveTextContent("before_65");
});
