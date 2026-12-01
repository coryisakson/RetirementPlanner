// Test-only: recommendation run fixtures for the fake server.
import type {
  RecCandidate,
  RecDecision,
  RecMetrics,
  RecommendationDiff,
  RecommendationRun,
  RecommendationWeights,
} from "./api";

export const PRESETS: Record<string, RecommendationWeights> = {
  balanced: { spending: "1", success: "1", stability: "1", heirs: "1", worst_case: "1" },
  max_spending: { spending: "3", success: "1", stability: "0.5", heirs: "0", worst_case: "0.5" },
  safety_first: { spending: "0.5", success: "3", stability: "1", heirs: "0", worst_case: "2" },
  heirs: { spending: "0.5", success: "1", stability: "0", heirs: "3", worst_case: "1" },
};

const metrics = (spending: string, success: string): RecMetrics => ({
  spending,
  success,
  stability: "0.95",
  heirs: "800000",
  worst_case: "200000",
  heirs_measure: "net_to_heirs",
  paths: 100,
  median_lifetime_federal_tax: "300000",
  median_ending_balance: "900000",
});

function candidate(
  decision: string,
  vid: string,
  label: string,
  score: string,
  rank: number,
  m: RecMetrics,
): RecCandidate {
  return {
    key: `${decision}=${vid}`,
    decision,
    label,
    value: vid,
    order: rank - 1,
    as_entered: rank === 2,
    scenario_hash: `h-${decision}-${vid}`,
    paths_hash: "paths-abc",
    metrics: m,
    normalised: {
      spending: "1",
      success: m.success,
      stability: "0.95",
      heirs: "0.3",
      worst_case: "0.1",
    },
    contributions: {
      spending: "0.2",
      success: "0.18",
      stability: "0.19",
      heirs: "0.06",
      worst_case: "0.02",
    },
    score,
    feasible: true,
    rank,
  };
}

function decision(
  key: string,
  title: string,
  section: "working" | "retirement",
  win: [string, string, string],
  runner: [string, string, string],
  closeCall = false,
): RecDecision {
  const a = candidate(key, win[0], win[1], win[2], 1, metrics("3000000", "0.95"));
  const b = candidate(key, runner[0], runner[1], runner[2], 2, metrics("2900000", "0.90"));
  const gap = (Number(win[2]) - Number(runner[2])).toFixed(6);
  return {
    key,
    section,
    location_id: section === "retirement" ? "us-id-mccall" : null,
    title,
    status: "searched",
    not_applicable: null,
    as_entered: runner[1],
    chosen: a.key,
    chosen_label: win[1],
    chosen_value: win[0],
    changed: true,
    runner_up: b.key,
    runner_up_label: runner[1],
    score_gap: gap,
    relative_gap: (Number(gap) / Number(runner[2])).toFixed(4),
    close_call: closeCall,
    reason: `Change to ${win[1]}: best of 2 candidates. Runner-up ${runner[1]} scores ${gap} lower.`,
    candidates: [a, b],
    grid: "two options",
  };
}

export function recommendationRun(
  id: number,
  planId: number,
  version: number,
  weights: RecommendationWeights,
): RecommendationRun {
  const roth = decision(
    "roth_split:alex-401k",
    "Alex 401(k): pre-tax vs Roth share of the employee deferral",
    "working",
    ["1", "100% Roth, 0% pre-tax", "0.910000"],
    ["0.2", "20% Roth", "0.890000"],
  );
  const megaBackdoor: RecDecision = {
    ...roth,
    key: "after_tax:alex-401k",
    title: "Alex 401(k): after-tax contributions (mega-backdoor)",
    status: "not_applicable",
    not_applicable: "the plan does not allow after-tax contributions (checkbox unticked)",
    chosen: null,
    chosen_label: null,
    runner_up: null,
    runner_up_label: null,
    score_gap: null,
    relative_gap: null,
    changed: false,
    reason: "Not applicable.",
    candidates: [],
  };
  const spending = decision(
    "spending_strategy",
    "Withdrawal (spending) strategy and its settings",
    "retirement",
    ["buckets", "buckets (2 years cash, 6 years bonds, refill after up years)", "0.950000"],
    ["fixed", "fixed spending (the plan's amount, indexed)", "0.940000"],
  );
  const ss = decision(
    "social_security:taxpayer",
    "Alex: Social Security claiming age",
    "retirement",
    ["70", "claim at 70", "0.951000"],
    ["67", "claim at 67", "0.950000"],
    true,
  );
  return {
    id,
    plan_id: planId,
    version,
    status: "done",
    seed: 1,
    weights,
    evaluations: 33,
    max_evaluations: 60,
    score: "0.951000",
    truncated: false,
    created_at: new Date(Date.UTC(2026, 11, 1, 12, id)).toISOString(),
    finished_at: new Date(Date.UTC(2026, 11, 1, 12, id)).toISOString(),
    error: null,
    applied_version: null,
    input_hash: "in-hash",
    rules_hash: "rules-hash",
    engine_version: "0.0.1",
    request: { weights },
    changes: ["Alex 401(k): 20% Roth -> 100% Roth, 0% pre-tax"],
    result: {
      method: "Every candidate runs the full projection on the same return paths.",
      algorithm: "Coordinate search.",
      snapshot: {
        scenario_hash: "in-hash-0123456789",
        rules_years: ["2026 verified"],
        seed: 1,
        market_model: "lognormal",
        paths: 100,
        paths_hash: "paths-abc-0123456789",
        weights,
        min_success_rate: null,
        passes: 1,
      },
      scale: "3000000.00",
      reference: metrics("2900000", "0.90"),
      recommended: metrics("3000000", "0.95"),
      reference_score: "0.880000",
      recommended_score: "0.951000",
      working: {
        decisions: [roth, megaBackdoor],
        bridge: {
          needed: false,
          first_retired_year: 2031,
          access_year: 2028,
          years: [],
          need_real: "0",
          available_real: "450000",
          shortfall_real: "0",
          penalty_years: [],
          explanation: "No bridge needed: retirement money is penalty-free from 2028.",
          trace: [],
        },
        notes: [],
      },
      retirement: [
        {
          location_id: "us-id-mccall",
          name: "McCall, Idaho",
          currency: "USD",
          first_year: 2031,
          last_year: 2065,
          us_resident: true,
          decisions: [spending, ss],
          spending_settings: [
            {
              key: "cash_bucket",
              label: "cash bucket: 2 years of spending",
              value: "220000",
              note: "USD",
            },
          ],
          cliff_targets: [
            {
              key: "aca",
              label: "ACA subsidy cliff",
              years: [2031, 2032],
              limit_note: "keep MAGI at or under the next threshold",
              min_headroom: "-35749",
              over_years: [2031],
              amount: null,
            },
          ],
          notes: [],
        },
      ],
      recommended_hash: "rec-hash",
      changes: ["Alex 401(k): 20% Roth -> 100% Roth, 0% pre-tax"],
      evaluations: 33,
      projections: 3300,
      truncated: false,
      truncated_reason: null,
      disclaimer: "Planning estimates, not personalised financial advice.",
      runtime_seconds: "12.5",
    },
  };
}

export const REC_DIFF: RecommendationDiff = {
  older: "run 1 (version 1)",
  newer: "run 2 (version 1)",
  inputs_changed: false,
  weights_changed: true,
  seed_changed: false,
  decisions: [
    {
      key: "spending_strategy",
      title: "Withdrawal (spending) strategy and its settings",
      old: "fixed spending",
      new: "guardrails",
      old_score: "0.95",
      new_score: "0.97",
      changed: true,
    },
  ],
  score_change: "0.02",
  summary: "1 of 1 decisions changed; weights changed",
};
