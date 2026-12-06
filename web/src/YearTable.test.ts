import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { expect, test } from "vitest";
import type { CliffYear, Headroom, YearRow } from "./api";
import { CLIFF_NAMES, Detail, nearCliffs } from "./YearTable";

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
  expect(Object.keys(CLIFF_NAMES).sort()).toEqual(["aca", "aca_silver", "irmaa", "medicaid"]);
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
