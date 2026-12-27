import type { ProjectionResult } from "./api";
import { money } from "./format";

/** The headline tax figure's name (major-costs review §6.1, A5): federal + state/local income
 * tax, less the foreign tax credit. "Federal" appears only next to a federal-only number. */
export const INCOME_TAX_LABEL = "Lifetime income tax (federal + state)";

/** The lifetime income tax and its parts, in dollars (nominal). */
export interface LifetimeIncomeTax {
  total: number;
  /** Federal tax, with NIIT and the 10% additional tax, before the foreign tax credit. */
  federal: number;
  /** State and local income tax, at home or abroad. */
  stateLocal: number;
  foreignCredit: number;
}

/** From the summary's own figures: `lifetime_us_and_local_tax` (federal − foreign tax credit +
 * local). A result from before that field existed falls back to the same sum of its parts. */
export function lifetimeIncomeTax(s: ProjectionResult["summary"]): LifetimeIncomeTax {
  const federal = Number(s.lifetime_federal_tax ?? 0);
  const stateLocal = Number(s.lifetime_local_tax ?? 0);
  const foreignCredit = Number(s.lifetime_foreign_tax_credit ?? 0);
  const total =
    s.lifetime_us_and_local_tax != null
      ? Number(s.lifetime_us_and_local_tax)
      : federal - foreignCredit + stateLocal;
  return { total, federal, stateLocal, foreignCredit };
}

/** "of which federal $X, state and local $Y" (and the foreign tax credit when there is one). */
export function incomeTaxParts(t: LifetimeIncomeTax): string {
  const parts = [`of which federal ${money(t.federal)}`, `state and local ${money(t.stateLocal)}`];
  if (t.foreignCredit) parts.push(`foreign tax credit −${money(t.foreignCredit)}`);
  return parts.join(", ");
}
