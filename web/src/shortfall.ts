/** Headline for a projection that runs short: when it first happens, then how many years in all.
 * A plan can run short early and recover (Social Security, a sale), so the year it starts matters
 * more than the count; "not every year" flags that the years are not one unbroken run. */
export function shortfallLabel(years: number[]): string {
  const sorted = [...years].sort((a, b) => a - b);
  const count = sorted.length;
  const unbroken = sorted.every((y, i) => i === 0 || y === sorted[i - 1] + 1);
  const n = `${count} year${count === 1 ? "" : "s"}`;
  return `Shortfall from ${sorted[0]} (${n}${unbroken ? "" : ", not every year"})`;
}
