import { expect, test } from "vitest";
import { distinctBalances, type BalanceFigure } from "./balanceFigures";

const make = (nth: string | null, ati: string | null, end: string | null): BalanceFigure[] => [
  { key: "net_to_heirs", label: "Net to heirs", short: "net to heirs", value: nth },
  {
    key: "after_tax_ending",
    label: "After-tax ending balance",
    short: "after-tax ending balance",
    value: ati,
  },
  { key: "ending", label: "Ending balance (2065)", short: "ending balance", value: end },
];

// Mirrors OverviewHeader.test.tsx "Ending balance is omitted when it equals Net to heirs".
test("three equal figures collapse to one tile that says what it equals", () => {
  const out = distinctBalances(make("766515.00", "766515.40", "766514.60"));
  expect(out).toHaveLength(1);
  expect(out[0].label).toBe("Net to heirs (= after-tax ending balance and ending balance)");
  expect(out[0].text).toBe("$766,515");
});

test("figures that differ each keep a tile, in order, without a note", () => {
  const out = distinctBalances(make("700000", "766515", "900000"));
  expect(out.map((o) => o.label)).toEqual([
    "Net to heirs",
    "After-tax ending balance",
    "Ending balance (2065)",
  ]);
});

test("only the equal pair is merged, and absent figures are skipped", () => {
  const out = distinctBalances(make(null, "420500", "420500"));
  expect(out).toHaveLength(1);
  expect(out[0].label).toBe("After-tax ending balance (= ending balance)");
  const mixed = distinctBalances(make("1500000", "420500", "420500"));
  expect(mixed.map((o) => o.text)).toEqual(["$1,500,000", "$420,500"]);
});
