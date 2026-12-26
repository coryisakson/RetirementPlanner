import type { Dec, OptimizerResult, SimulationResult } from "./api";
import { money, percent } from "./format";

/** One sentence for what the optimizer's schedule changes, from the same before/after summaries
 * the table below it shows. Each figure carries the direction in words (lowers / raises) and the
 * dollar basis. Lifetime federal tax is nominal everywhere in the app; net to heirs follows the
 * real switch when the summary has a real figure. Describes the change; it does not advise. */
export function optimizerTrade(r: OptimizerResult, real: boolean): string {
  const move = (verb: [string, string], noun: string, before: Dec, after: Dec, units: string) => {
    const delta = Number(after) - Number(before);
    if (money(delta) === money(0)) return `leaves ${noun} unchanged at ${money(Number(after))}`;
    return `${delta < 0 ? verb[0] : verb[1]} ${noun} by ${money(Math.abs(delta))} (${units})`;
  };
  const tax = move(
    ["lowers", "raises"],
    "lifetime federal tax",
    r.before.lifetime_federal_tax,
    r.after.lifetime_federal_tax,
    "nominal dollars",
  );
  const useReal = real && r.before.net_to_heirs_real != null && r.after.net_to_heirs_real != null;
  const heirsBefore = useReal ? r.before.net_to_heirs_real : r.before.net_to_heirs;
  const heirsAfter = useReal ? r.after.net_to_heirs_real : r.after.net_to_heirs;
  const hasHeirs = heirsBefore != null && heirsAfter != null;
  // The after-tax ending balance has no real-dollar figure in the summary: it is always nominal.
  const units = hasHeirs && useReal ? "real dollars" : "nominal dollars";
  const [noun, before, after] = hasHeirs
    ? (["net to heirs", heirsBefore, heirsAfter] as const)
    : ([
        "after-tax ending balance",
        r.before.after_tax_ending_balance,
        r.after.after_tax_ending_balance,
      ] as const);
  const second = move(["lowers", "raises"], noun, before, after, units);
  const taxDown = Number(r.after.lifetime_federal_tax) < Number(r.before.lifetime_federal_tax);
  const valueDown = Number(after) < Number(before);
  const join = taxDown && valueDown ? ", but" : ", and";
  return `Compared with the plan as entered, the optimized schedule ${tax}${join} ${second}.`;
}

/** The lead sentence(s) of a Monte Carlo result. `success_rate` is the share of simulated paths in
 * which no year ran short (the engine counts a path as a success when its projection has no
 * shortfall year). Ending balances in the result are in start-year dollars. */
export function monteCarloLead(r: SimulationResult): { paths: string; contrast: string } {
  const m = r.main;
  return {
    paths: `${percent(m.success_rate, 1)} of ${m.paths.toLocaleString("en-US")} simulated paths never ran short; the median path ends with ${money(Number(m.ending_balance.p50))} (start-year dollars).`,
    contrast:
      "The fixed-return projection on the Overview is a different calculation: one steady return every year, not many random or historical ones. These results come from assumptions, not forecasts.",
  };
}
