import { expect, test } from "vitest";
import type { CliffYear, Headroom } from "./api";
import { CLIFF_NAMES, nearCliffs } from "./YearTable";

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
