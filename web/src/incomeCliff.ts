// Income-cliff wording (major-costs.md §6.1): the ACA credit lost to the cliff and the IRMAA
// surcharge are already inside Health care, so the UI calls them the "income-cliff effect" and
// never adds them to a total.

const years = (list: number[]) =>
  list.length > 3 ? `${list.slice(0, 3).join(", ")}…` : list.join(", ");

/** The over-the-cliff issue line. A $0 loss is correct when income is far enough above the line
 * that no credit would be due anyway (cliffs/aca.py), so it says so instead of reading as a
 * contradiction. */
export function overAcaText(overYears: number[], lifetimeLoss: string): string {
  const head = `Over the ACA subsidy cliff in ${years(overYears)}`;
  return Number(lifetimeLoss) === 0
    ? `${head}: crossing it cost $0, because at this income the credit would be $0 even without the cliff`
    : head;
}
