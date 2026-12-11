import { expect, test } from "vitest";
import { shortfallLabel } from "./shortfall";

test("names the first shortfall year and the count", () => {
  expect(shortfallLabel([2027])).toBe("Shortfall from 2027 (1 year)");
  expect(shortfallLabel([2030, 2031, 2032])).toBe("Shortfall from 2030 (3 years)");
});

test("says so when later years are funded again", () => {
  expect(shortfallLabel([2030, 2031, 2040])).toBe(
    "Shortfall from 2030 (3 years, not every year)",
  );
});

test("a long unbroken run is one phrase", () => {
  const ys = Array.from({ length: 31 }, (_, i) => 2030 + i);
  expect(shortfallLabel(ys)).toBe("Shortfall from 2030 (31 years)");
});
