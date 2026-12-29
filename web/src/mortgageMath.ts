// A mortgage's calculated payment and payoff time (UX I-S9). Display only: the engine still takes
// the stored payment, so nothing here changes a projection.

/** Monthly principal and interest that pays `balance` off in `months` at a yearly `rate` (decimal). */
export function calcPayment(balance: number, rate: number, months: number): number | null {
  if (!(balance > 0) || !(months > 0) || !(rate >= 0)) return null;
  const r = rate / 12;
  if (r === 0) return balance / months;
  return (balance * r) / (1 - Math.pow(1 + r, -months));
}

/** Months a payment takes to pay `balance` off, or null when it never does. */
export function payoffMonths(balance: number, rate: number, payment: number): number | null {
  if (!(balance > 0) || !(payment > 0) || !(rate >= 0)) return null;
  const r = rate / 12;
  if (r === 0) return Math.ceil(balance / payment);
  if (payment <= balance * r) return null;
  return Math.ceil(-Math.log(1 - (balance * r) / payment) / Math.log(1 + r));
}

/** A sentence when the payment does not pay the loan off in the months left (a year or more out). */
export function paymentMismatch(
  balance: number,
  rate: number,
  payment: number,
  monthsLeft: number,
): string | null {
  if (!(monthsLeft > 0)) return null;
  const n = payoffMonths(balance, rate, payment);
  const left = `${(monthsLeft / 12).toFixed(1).replace(/\.0$/, "")} years`;
  if (n === null)
    return `Your payment does not cover the interest, so the loan never pays off (you entered ${left} left).`;
  if (Math.abs(n - monthsLeft) < 12) return null;
  return `Your payment pays this off in ${(n / 12).toFixed(1).replace(/\.0$/, "")} years, not ${left}.`;
}
