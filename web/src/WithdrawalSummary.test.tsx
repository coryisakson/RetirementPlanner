import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { ProjectionResult } from "./api";
import WithdrawalSummary from "./WithdrawalSummary";

const line = (account_id: string, treatment: string, amount: string, taxable: string) => ({
  account_id,
  purpose: "spending",
  treatment,
  amount,
  taxable,
});

const rows = [
  {
    deflator: "1",
    withdrawals_total: "15000.00",
    withdrawals: [
      line("a1", "ordinary", "10000.00", "10000.00"),
      line("a2", "qualified_roth", "5000.00", "0.00"),
    ],
  },
  {
    deflator: "1",
    withdrawals_total: "3000.00",
    withdrawals: [
      line("a1", "ordinary", "2500.00", "2500.00"),
      line("zz9", "basis", "500.00", "0.00"),
    ],
  },
];
const result = { rows } as unknown as ProjectionResult;
const accounts = new Map([
  ["a1", { name: "John 401(k)", kind: "employer_plan" }],
  ["a2", { name: "Joint Roth", kind: "roth_ira" }],
]);

test("starts open (Withdrawals' main content) and totals withdrawals by account, largest first", () => {
  const { container } = render(<WithdrawalSummary result={result} accounts={accounts} />);
  expect(container.querySelector("details")!.hasAttribute("open")).toBe(true);
  const table = screen.getByRole("table", { name: "Withdrawals by account", hidden: true });
  const body = within(table).getAllByRole("row", { hidden: true }).slice(1);
  expect(body[0].textContent).toContain("John 401(k)");
  expect(body[0].textContent).toContain("$12,500");
  expect(body[1].textContent).toContain("Joint Roth");
  expect(body[1].textContent).toContain("$5,000");
  expect(body[2].textContent).toContain("zz9");
  expect(body[2].textContent).toContain("$500");
});

test("subtotals by account type; unknown ids fall back to the raw id", () => {
  render(<WithdrawalSummary result={result} accounts={accounts} />);
  const table = screen.getByRole("table", { name: "Withdrawals by account type", hidden: true });
  const text = within(table)
    .getAllByRole("row", { hidden: true })
    .map((r) => r.textContent ?? "");
  expect(text.some((t) => t.includes("401(k)") && t.includes("$12,500"))).toBe(true);
  expect(text.some((t) => t.includes("Roth IRA") && t.includes("$5,000"))).toBe(true);
  expect(text.some((t) => t.includes("Unknown") && t.includes("$500"))).toBe(true);
});

test("real dollars deflate each year's amounts", () => {
  const r = {
    rows: [
      {
        deflator: "2",
        withdrawals_total: "100",
        withdrawals: [line("a1", "ordinary", "100", "100")],
      },
    ],
  } as unknown as ProjectionResult;
  render(<WithdrawalSummary result={r} accounts={accounts} real />);
  const table = screen.getByRole("table", { name: "Withdrawals by account", hidden: true });
  expect(table.textContent).toContain("$50");
});
