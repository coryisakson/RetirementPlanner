import { expect, test } from "vitest";
import { calcPayment, paymentMismatch, payoffMonths } from "./mortgageMath";

// Standard amortization: $300,000 at 6% for 360 months is $1,798.65 a month, the textbook figure
// 300000 * 0.005 / (1 - 1.005^-360).
test("payment on a 30-year loan matches the standard formula", () => {
  expect(calcPayment(300000, 0.06, 360)!).toBeCloseTo(1798.65, 2);
  expect(calcPayment(120000, 0, 240)).toBe(500);
  expect(calcPayment(0, 0.06, 360)).toBeNull();
});

test("payoff time inverts the payment", () => {
  const p = calcPayment(300000, 0.06, 360)!;
  expect(payoffMonths(300000, 0.06, p)).toBe(360);
  expect(payoffMonths(300000, 0.06, 1000)).toBeNull();
});

test("a mismatch is named only when it is a year or more", () => {
  expect(paymentMismatch(300000, 0.06, 1798.65, 360)).toBeNull();
  expect(paymentMismatch(300000, 0.06, 2000, 360)).toMatch(
    /pays this off in 23.2 years, not 30 years/,
  );
  expect(paymentMismatch(300000, 0.06, 1000, 360)).toMatch(/never pays off/);
});
