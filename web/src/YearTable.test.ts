import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { expect, test } from "vitest";
import type { CliffYear, Headroom, YearRow } from "./api";
import { RESULT } from "./testFixtures";
import YearTable, { capStanding, CLIFF_NAMES, Detail, nearCliffs } from "./YearTable";

const silver: Headroom = {
  cliff: "aca_silver",
  label: "ACA Silver: 87%→73% AV at 200% FPL",
  magi: "40000",
  threshold: "42300",
  headroom: "2300",
  over_by: null,
  near: true,
  applies_to_year: 2026,
};

const year = (h: Headroom) => ({ headroom: [h] }) as unknown as CliffYear;

test("every cliff kind has a display name, including ACA Silver", () => {
  expect(CLIFF_NAMES.aca_silver).toBe("ACA Silver");
  expect(Object.keys(CLIFF_NAMES).sort()).toEqual([
    "aca",
    "aca_silver",
    "aca_target",
    "irmaa",
    "medicaid",
  ]);
});

test("nearCliffs picks up the Silver room within the margin and skips it past 250%", () => {
  expect(nearCliffs(year(silver), 5000)).toEqual([silver]);
  expect(nearCliffs(year(silver), 2000)).toEqual([]);
  const over = { ...silver, headroom: null, over_by: "10", near: false };
  expect(nearCliffs(year(over), 5000)).toEqual([]);
});

test("year detail sections are collapsible; only withdrawals is open and the policy note stays visible", () => {
  const row = {
    year: 2030,
    income: { wages: "1000" },
    withdrawals: [],
    penalties: [],
    end_balances: { a1: "5000" },
    trace: [],
    cliffs: { coverage: {}, magi: {}, headroom: [], trace: [] },
    spending: "2000",
    deflator: "1",
  } as unknown as YearRow;
  const { container } = render(
    createElement(Detail, { row, real: false, policy: "Brokerage first" }),
  );
  const sections = [...container.querySelectorAll(".detail-grid details")];
  const headings = sections.map((d) => d.querySelector("summary")?.textContent);
  expect(headings).toEqual(
    expect.arrayContaining(["Income", "Withdrawals by source", "End balances", "Spending"]),
  );
  const open = (name: string) =>
    sections.find((d) => d.querySelector("summary")?.textContent === name)!.hasAttribute("open");
  expect(open("Withdrawals by source")).toBe(true);
  expect(open("Income")).toBe(false);
  expect(open("End balances")).toBe(false);
  expect(sections.filter((d) => d.hasAttribute("open"))).toHaveLength(1);
  const note = screen.getByText("Chosen policy: Brokerage first");
  expect(note.closest("details")).toBeNull();
});

const detailRow = {
  year: 2030,
  income: { social_security: "1000" },
  withdrawals: [
    {
      account_id: "alex-401k",
      purpose: "conversion",
      treatment: "qualified_roth",
      amount: "100",
      taxable: "0",
    },
  ],
  penalties: [{ rule: "10% early", tax: "10", base: "100", account_id: "alex-401k" }],
  end_balances: { "alex-401k": "5000", "gone-id": "1" },
  trace: [],
  cliffs: { coverage: {}, magi: {}, headroom: [], trace: [] },
  spending: "2000",
  deflator: "1",
} as unknown as YearRow;

test("year detail shows entered account names, never the raw id, when labels resolve", () => {
  const { container } = render(
    createElement(Detail, {
      row: detailRow,
      real: false,
      labels: { "alex-401k": "Alex 401(k) - Acme", "gone-id": "Cash" },
    }),
  );
  expect(container.textContent).not.toContain("alex-401k");
  expect(container.textContent).not.toContain("gone-id");
  expect(screen.getAllByText(/Alex 401\(k\) - Acme/).length).toBeGreaterThanOrEqual(3);
  expect(screen.getByText("Conversion (Roth)")).toBeTruthy();
  expect(screen.getByText("Qualified Roth (tax-free)")).toBeTruthy();
  expect(screen.getByText("Social security")).toBeTruthy();
});

test("year detail falls back to the raw id for an unresolvable account", () => {
  const { container } = render(createElement(Detail, { row: detailRow, real: false }));
  expect(container.textContent).toContain("alex-401k");
});

test("the withdrawals section spans the full grid row", () => {
  const { container } = render(createElement(Detail, { row: detailRow, real: false }));
  const section = [...container.querySelectorAll(".detail-grid > section")].find((s) =>
    s.textContent?.includes("Withdrawals by source"),
  );
  expect(section?.classList.contains("wide")).toBe(true);
});

const toggleRow = (year: number) =>
  ({ ...RESULT.rows[0], year, end_balances: { a1: "5000" } }) as unknown as YearRow;

test("clicking a year row toggles its detail; the button toggles once; detail clicks keep it open", () => {
  const { container } = render(
    createElement(YearTable, { rows: [toggleRow(2030), toggleRow(2031)], real: false }),
  );
  const mainRow = screen.getByRole("rowheader", { name: "2030" }).closest("tr")!;
  const button = screen.getByRole("button", { name: /math for 2030/ });
  expect(container.querySelector("#detail-2030")).toBeNull();
  fireEvent.click(mainRow);
  expect(container.querySelector("#detail-2030")).not.toBeNull();
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(container.querySelector("#detail-2031")).toBeNull();
  // A click inside the detail does not collapse it.
  fireEvent.click(container.querySelector("#detail-2030 summary")!);
  fireEvent.click(container.querySelector("#detail-2030")!);
  expect(container.querySelector("#detail-2030")).not.toBeNull();
  fireEvent.click(mainRow);
  expect(container.querySelector("#detail-2030")).toBeNull();
  // The button alone toggles exactly once per click.
  fireEvent.click(button);
  expect(container.querySelector("#detail-2030")).not.toBeNull();
  expect(button).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(button);
  expect(container.querySelector("#detail-2030")).toBeNull();
});

test("a hint line says the year rows expand", () => {
  render(createElement(YearTable, { rows: [toggleRow(2030)], real: false }));
  expect(
    screen.getByText("Click a year for income, per-account withdrawals and end balances."),
  ).toHaveClass("help");
});

test("year detail falls back to the raw id for an account with no entered name", () => {
  render(
    createElement(YearTable, {
      rows: [toggleRow(2030)],
      real: false,
      labels: { other: "Other account" },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /math for 2030/ }));
  fireEvent.click(screen.getByText("End balances"));
  expect(screen.getByText("a1")).toBeInTheDocument();
});

const capHeadroom = (over: boolean): Headroom => ({
  cliff: "aca_target",
  label: "ACA cap: 250% FPL less $5,000 buffer",
  magi: "62000",
  threshold: "60000",
  headroom: over ? null : "4000",
  over_by: over ? "3000" : null,
  near: false,
  applies_to_year: 2030,
  target_fpl_pct: 250,
});

const capRow = (over: boolean, forced: boolean) =>
  ({
    cliffs: year(capHeadroom(over)),
    trace: forced
      ? [
          {
            step: "cap_fill",
            description: "ACA cap fill",
            rules: {},
            lines: { over_cap_before_draws: "1" },
          },
        ]
      : [],
  }) as unknown as YearRow;

test("capStanding reads the cap percentage from the field, not the label wording", () => {
  const m = (v: string) => `$${v}`;
  const reworded = (h: Headroom): YearRow =>
    ({ cliffs: year({ ...h, label: "Target line" }), trace: [] }) as unknown as YearRow;
  expect(capStanding(reworded(capHeadroom(false)), m)?.text).toContain("250% cap");
  const noPct = { ...capHeadroom(false), target_fpl_pct: undefined };
  expect(capStanding(reworded(noPct), m)?.text).toContain("your ACA cap");
});

test("capStanding says the room left, or the overage and why it cannot be avoided", () => {
  const m = (v: string) => `$${v}`;
  expect(capStanding(capRow(false, false), m)).toEqual({
    text: "$4000 of MAGI room left under your 250% cap",
    over: false,
  });
  expect(capStanding(capRow(true, false), m)).toEqual({
    text: "MAGI is $3000 over your 250% cap",
    over: true,
  });
  expect(capStanding(capRow(true, true), m)?.text).toContain("alone exceed the cap");
  expect(capStanding({ cliffs: year(silver), trace: [] } as unknown as YearRow, m)).toBeNull();
});
