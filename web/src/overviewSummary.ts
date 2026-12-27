import type { ProjectionResult } from "./api";
import { money } from "./format";
import { lifetimeIncomeTax } from "./incomeTax";
import { shortfallLabel } from "./shortfall";

/** The Overview's plain-language summary: what the projection on screen says, in sentences built
 * only from figures the client already holds, formatted as the header formats them. It describes
 * the projection; it makes no recommendation. */
export interface OverviewSummary {
  /** Whether any projected year runs short. */
  funded: boolean;
  /** Sentence 1: funded or not, with the same wording as the header's funded text. */
  coverage: string;
  /** Sentence 2: where the projection ends and what the lifetime income tax is. */
  money: string;
  /** Sentence 3, when input issues are open: they may change the figures. Null otherwise. */
  issues: string | null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function overviewSummary(
  result: ProjectionResult,
  real: boolean,
  issueCount: number,
): OverviewSummary {
  const s = result.summary;
  const dollars = (v: string | null | undefined) => money(Number(v));
  const shortfall = s.shortfall_years;
  const funded = shortfall.length === 0;
  const coverage = funded
    ? `Funded through ${result.end_year}: this projection covers spending in every year.`
    : `${shortfallLabel(shortfall)}: spending is not fully covered in those years.`;
  const heirs = real ? s.net_to_heirs_real : s.net_to_heirs;
  const units = real ? "real (start-year) dollars" : "nominal dollars";
  const ending = real ? s.ending_balance_real : s.ending_balance;
  const tax = `${money(lifetimeIncomeTax(s).total)} of lifetime income tax, federal and state (nominal dollars)`;
  const moneyLine =
    heirs != null
      ? `By ${result.end_year} it leaves ${dollars(heirs)} net to heirs in ${units}, with ${tax}.`
      : `By ${result.end_year} it ends with a balance of ${dollars(ending)} in ${units}, with ${tax}.`;
  const issues =
    issueCount > 0
      ? `${plural(issueCount, "input issue")} still open, so these figures may change.`
      : null;
  return { funded, coverage, money: moneyLine, issues };
}
