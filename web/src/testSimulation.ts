import type {
  Band,
  PathSummary,
  Percentiles,
  ProjectionResult,
  SimulationDefaults,
  SimulationJob,
  SpendingStrategy,
  StrategyRun,
} from "./api";

export const SIMULATION_DEFAULTS: SimulationDefaults = {
  dataset: {
    name: "JST Macrohistory R6 (USA)",
    source: "Jordà-Schularick-Taylor Macrohistory Database, release 6, licence CC BY-NC-SA 4.0.",
    first_year: 1891,
    last_year: 2020,
  },
  parameters: {
    mean: { stocks: "0.114", bonds: "0.056", inflation: "0.029", fx: "0" },
    vol: { stocks: "0.186", bonds: "0.095", inflation: "0.036", fx: "0.118" },
    correlation: [],
    source: "Computed from the dataset; assumptions, not forecasts.",
  },
  stress: [{ name: "crash_early", label: "Crash in years 1-3", description: "2000-2002 first" }],
  spending_kinds: ["fixed", "fixed_real", "guardrails"],
  max_paths: 10000,
  max_seconds: 120,
  workers: 8,
};

const pcts = (base: number): Percentiles => ({
  p10: String(base * 0.5),
  p25: String(base * 0.8),
  p50: String(base),
  p75: String(base * 1.2),
  p90: String(base * 1.6),
});
const band = (year: number, base: number): Band => ({ year, ...pcts(base) });

const path = (index: number, origin: number | null, success: boolean, end: string) =>
  ({
    index,
    label: origin ? `historical ${origin}` : `lognormal Monte Carlo seed 1 path ${index}`,
    origin_year: origin,
    success,
    first_shortfall_year: success ? null : 2050,
    ending_balance_real: end,
    lowest_spending_real: "60000",
    net_to_heirs_real: end,
  }) satisfies PathSummary;

/** A finished Monte Carlo job: 82.5% success, one stress row and one traced path. */
export function simulationJob(
  planId: number,
  version: number,
  traced: ProjectionResult,
): SimulationJob {
  const run: StrategyRun = {
    strategy: { kind: "guardrails" } as SpendingStrategy,
    description: "guardrails (initial 4.50%)",
    paths: 2,
    success_rate: "0.825",
    balance_bands: [band(2026, 1000000), band(2027, 1100000)],
    spending_bands: [band(2026, 80000), band(2027, 82000)],
    short_by_year: [
      { year: 2026, share: "0" },
      { year: 2027, share: "0.175" },
    ],
    ending_balance: pcts(1100000),
    ending_histogram: [],
    net_to_heirs: pcts(1000000),
    lifetime_federal_tax: pcts(200000),
    stability: {
      share_of_paths_with_a_cut: "0.3",
      mean_cut_years: "1.2",
      deepest_cut: "0.19",
      deepest_cut_p90: "0.1",
      lowest_spending_real: "55000",
      lowest_spending_real_p10: "70000",
      yearly_change: { p10: "-0.1", p25: "0", p50: "0", p75: "0.02", p90: "0.1" },
      explanation: "Year-over-year change in real funded spending.",
    },
    worst: path(1, null, false, "0"),
    path_summaries: [path(0, null, true, "1500000"), path(1, null, false, "0")],
    traced: [
      {
        name: "p50",
        index: 0,
        result: { ...traced, return_path: "lognormal Monte Carlo seed 1 path 0" },
      },
    ],
  };
  return {
    id: 7,
    plan_id: planId,
    version,
    status: "done",
    model: "lognormal",
    seed: 1,
    paths_done: 2,
    paths_total: 2,
    success_rate: "0.825",
    created_at: "2026-12-01T00:00:00Z",
    finished_at: "2026-12-01T00:00:09Z",
    error: null,
    request: {},
    result: {
      model: "lognormal",
      market: { model: "lognormal", seed: 1, paths: 2 } as SimulationJob["request"] as never,
      seed: 1,
      paths_requested: 2,
      paths_completed: 2,
      truncated: false,
      dataset: "JST Macrohistory R6 test",
      parameters: SIMULATION_DEFAULTS.parameters,
      start_year: 2026,
      end_year: 2027,
      main: run,
      comparison: null,
      paired: null,
      stress: [
        {
          name: "crash_early",
          label: "Crash in years 1-3",
          description: "2000-2002 first",
          success: false,
          first_shortfall_year: 2058,
          shortfall_years: 3,
          ending_balance_real: "0",
          lowest_spending_real: "40000",
          net_to_heirs_real: "0",
        },
      ],
      method: "Each path runs the full projection.",
      runtime_seconds: "8.7",
    },
  };
}
