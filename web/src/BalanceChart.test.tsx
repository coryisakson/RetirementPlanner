import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { AccountPlan, YearRow } from "./api";
import BalanceChart, { BalanceTooltipContent, tooltipRows } from "./BalanceChart";

const labels = { a: "Alex 401(k)", b: "Brokerage" };
const colors = { a: "#2a78d6", b: "#eb6834" };

test("tooltipRows formats each series and totals them", () => {
  const rows = tooltipRows({ year: 2030, a: 1234.5, b: 1000000 }, labels);
  expect(rows).toEqual([
    { label: "Alex 401(k)", amount: "$1,235", total: "$1,001,235" },
    { label: "Brokerage", amount: "$1,000,000", total: "$1,001,235" },
  ]);
});

test("tooltipRows total is zero for an empty point", () => {
  const rows = tooltipRows({}, labels);
  expect(rows.map((r) => r.amount)).toEqual(["$0", "$0"]);
  expect(rows.every((r) => r.total === "$0")).toBe(true);
  expect(tooltipRows({}, {})).toEqual([]);
});

test("tooltip content shows year, per-series amounts and a bold Total", () => {
  render(
    <BalanceTooltipContent
      point={{ year: 2031, a: 2000, b: 500 }}
      labels={labels}
      colors={colors}
    />,
  );
  expect(screen.getByText("Year 2031")).toBeInTheDocument();
  expect(screen.getByText("Alex 401(k)")).toBeInTheDocument();
  expect(screen.getByText("$2,000")).toBeInTheDocument();
  expect(screen.getByText("$500")).toBeInTheDocument();
  const total = screen.getByText("Total").parentElement as HTMLElement;
  expect(total.style.fontWeight).toBe("700");
  expect(within(total).getByText("$2,500")).toBeInTheDocument();
});

test("tooltip content renders nothing without a point", () => {
  const { container } = render(
    <BalanceTooltipContent point={undefined} labels={labels} colors={colors} />,
  );
  expect(container).toBeEmptyDOMElement();
});

test("a plan that runs out: the legend shows the first year's balances, not the final $0", () => {
  const at = (year: number, a1: string, a2: string) =>
    ({ year, deflator: "1", end_balances: { a1, a2 } }) as unknown as YearRow;
  const plans = [
    { account: { id: "a1", name: "Alex 401(k)", kind: "traditional_401k", owner: "taxpayer" } },
    { account: { id: "a2", name: "Brokerage", kind: "taxable", owner: "taxpayer" } },
  ] as unknown as AccountPlan[];
  render(
    <BalanceChart
      rows={[at(2030, "1500.00", "250.00"), at(2031, "0.00", "0.00")]}
      accounts={plans}
      info={{}}
      owners={{}}
      real={false}
    />,
  );
  expect(screen.getByTestId("legend-year")).toHaveTextContent(/^End of 2030/);
  const items = within(screen.getByRole("list", { name: "Chart legend" })).getAllByRole("listitem");
  expect(items[0]).toHaveTextContent("Alex 401(k) $1,500");
  expect(items[1]).toHaveTextContent("Brokerage $250");
});

test("legend still shows each series with its final value", () => {
  const row = {
    year: 2030,
    deflator: "1",
    end_balances: { a1: "1500.00", a2: "250.00" },
  } as unknown as YearRow;
  const plans = [
    { account: { id: "a1", name: "Alex 401(k)", kind: "traditional_401k", owner: "taxpayer" } },
    { account: { id: "a2", name: "Brokerage", kind: "taxable", owner: "taxpayer" } },
  ] as unknown as AccountPlan[];
  render(<BalanceChart rows={[row]} accounts={plans} info={{}} owners={{}} real={false} />);
  const legend = screen.getByRole("list", { name: "Chart legend" });
  const items = within(legend).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveTextContent("Alex 401(k) $1,500");
  expect(items[1]).toHaveTextContent("Brokerage $250");
});
