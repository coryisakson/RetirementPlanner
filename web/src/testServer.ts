// Test-only: an in-memory stand-in for the /api routes, installed as the fetch mock.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { vi, type MockInstance } from "vitest";
import type {
  AcaMetrics,
  CumulativeBenefits,
  LocationEntry,
  LocationProfile,
  OptimizerJob,
  RecommendationRun,
  RecommendationWeights,
  PlanDetail,
  Scenario,
  VersionDetail,
  VersionDiff,
  WizardDraft,
} from "./api";
import { SIMULATION_DEFAULTS, simulationJob } from "./testSimulation";
import { PRESETS, REC_DIFF, recommendationRun } from "./testRecommend";
import {
  ALT_PRESETS,
  EARLY_CLAIM,
  LEVERS,
  LOCATIONS,
  RESULT,
  SAMPLE,
  TIMELINES,
} from "./testFixtures";
import { valueLabel } from "./placeLabels";

/** The server's place check, simplified: every empty value (Medicaid only for a US place), an
 * amount unless it is the Medicaid yes/no or a list of bands (a table). */
function inspectPlace(p: LocationProfile): LocationEntry {
  const unverified: LocationEntry["unverified"] = [];
  const walk = (node: unknown, path: string) => {
    if (node === null || typeof node !== "object") return;
    if (!Array.isArray(node) && "value" in node) {
      const leaf = node as { value: unknown; todo?: string | null };
      if (leaf.value === null && (p.us_resident || path !== "medicaid_expansion"))
        unverified.push({
          path,
          label: valueLabel(path),
          todo: leaf.todo ?? "",
          kind: path === "medicaid_expansion" ? "yes_no" : /bands$/.test(path) ? "other" : "amount",
        });
      return;
    }
    if (Array.isArray(node)) node.forEach((x, i) => walk(x, `${path}[${i}]`));
    else for (const [k, x] of Object.entries(node)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(p, "");
  return { profile: p, builtin: false, unverified, assumptions: [], updated_at: null };
}

/** Synthetic ACA metrics for the two sides of the fake strategy comparison. */
const ACA_A: AcaMetrics = {
  lifetime_aca_credit: "10000",
  lifetime_aca_cliff_loss: "12036",
  over_aca_cliff_years: [2027],
  over_aca_target_years: [],
  lifetime_tax: "250000",
  ending_balance: "900000",
  total_conversions: "0",
  working_year_conversions: "0",
  retired_year_conversions: "0",
};
const ACA_B: AcaMetrics = {
  lifetime_aca_credit: "25000",
  lifetime_aca_cliff_loss: "0",
  over_aca_cliff_years: [],
  over_aca_target_years: [2028],
  lifetime_tax: "240000",
  ending_balance: "950000",
  total_conversions: "180000",
  working_year_conversions: "60000",
  retired_year_conversions: "120000",
};

interface FakePlan {
  detail: PlanDetail;
  scenarios: Map<number, Scenario>;
  /** The draft before each draft write or discard, newest last, for `/undo`. */
  undo?: PlanDetail["draft"][];
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export interface FakeServer {
  plans: Map<number, FakePlan>;
  addPlan: (
    name: string,
    scenario?: Scenario,
    extra?: { note?: string; copied_from?: { plan_id: number; version: number } },
  ) => PlanDetail;
  saveVersion: (id: number, scenario: Scenario, note?: string) => void;
  run: () => Response;
  diff: VersionDiff | null;
  fetchMock: MockInstance<typeof fetch>;
  jobs: Map<number, OptimizerJob>;
  optimizerRequests: unknown[];
  simulationRequests: unknown[];
  compareBodies: unknown[];
  recRuns: Map<number, RecommendationRun>;
  recRequests: unknown[];
  recStops: number[];
  /** The unfinished guided new plan (`/api/wizard-draft`). */
  wizardDraft: WizardDraft | null;
}

export const CUMULATIVE: CumulativeBenefits = {
  series: [62, 67, 70].map((age) => ({
    owner: "taxpayer",
    name: "Cory",
    claim_age: age,
    current: age === 67,
    years: [2030, 2031, 2032],
    cumulative: age === 62 ? ["20000", "40000", "60000"] : ["0", "30000", "62000"],
    cumulative_real: age === 62 ? ["20000", "40000", "60000"] : ["0", "30000", "62000"],
    breakeven_vs_62: age === 62 ? null : 2032,
  })),
  note: "Own retirement benefit, gross.",
};

/** A finished optimizer job: 2026-2027 conversions under IRMAA tier 1. */
export function optimizerJob(planId: number, version: number, request: unknown): OptimizerJob {
  const s = RESULT.summary;
  const year = (y: number, conversion: string, before: string) => ({
    year: y,
    action: conversion === "0" ? "none" : "bracket_22",
    conversion,
    conversion_real: conversion,
    deflator: "1",
    before,
    ordinary_taxable_income: "90000",
    taxable_income: "90000",
    irmaa_magi: "106000",
    aca_magi: "106000",
    federal_tax: "12000",
    marginal_rate: "0.22",
    limits: { "IRMAA MAGI under tier 1 (premiums 2028)": "109000" },
    trace: [
      {
        step: "roth_conversion",
        description: "Roth conversion (schedule): largest amount keeping magi_irmaa <= 109000",
        rules: { "irmaa.tiers.individual[1].magi_from": "109000" },
        lines: { convertible: "500000", converted: conversion },
      },
    ],
  });
  const strategy = {
    withdrawal: { kind: "baseline" as const },
    roth_conversion: {
      kind: "schedule" as const,
      schedule: { "2026": "50000.00", "2027": "48000.00" },
      limits: { irmaa_tier: 1 },
    },
    ltcg_harvest: false,
    charitable_giving: "0.00",
    use_qcd: false,
    terminal_tax_rate: "0.00",
  };
  const cand = {
    label: "9a: to the last dollar under IRMAA tier 1",
    source: "lever",
    objective: "250000",
    score: "250000",
    lifetime_federal_tax: "240000",
    lifetime_cliff_costs: "10000",
    lifetime_conversions: "90000",
    after_tax_ending_balance: "900000",
    shortfall_years: 0,
    feasible: true,
    infeasible_reason: null,
    claim_ages: null,
  };
  return {
    id: 7,
    plan_id: planId,
    version,
    status: "done",
    evaluations: 120,
    max_evaluations: 400,
    best_objective: "230000",
    created_at: "2026-11-30T12:00:00Z",
    finished_at: "2026-11-30T12:01:00Z",
    error: null,
    applied_version: null,
    request: request as OptimizerJob["request"],
    result: {
      objective: "lifetime tax + cliff costs",
      algorithm: "coordinate search",
      search_space: "years 2026-2027",
      limits_text: "under IRMAA tier 1",
      years: [2026, 2027],
      schedule: [year(2026, "50000.00", "0"), year(2027, "48000.00", "0"), year(2028, "0", "0")],
      strategy,
      claim_ages: null,
      before: { ...s, lifetime_federal_tax: "260000", score: "260000" },
      after: { ...s, lifetime_federal_tax: "225000", score: "230000" },
      before_objective: "260000",
      after_objective: "230000",
      no_conversions: { ...cand, label: "No conversions", source: "no_conversions" },
      best_lever: cand,
      candidates: [cand],
      evaluations: 120,
      truncated: false,
      truncated_reason: null,
      breaches: [],
      verified: true,
      trade_off: false,
      reason: "Lowest objective of 120 plans run: pass 1",
      runner_up: cand.label,
      score_gap: "20000",
      input_hash: "abc",
    },
  };
}

export function fakeServer(): FakeServer {
  const plans = new Map<number, FakePlan>();
  let nextId = 1;
  let clock = 0;
  let wizardStamp = 0;
  const now = () => new Date(Date.UTC(2026, 10, 30, 12, clock++)).toISOString();

  const saveVersion = (id: number, scenario: Scenario, note = "") => {
    const p = plans.get(id)!;
    const number = p.detail.versions.length + 1;
    p.scenarios.set(number, structuredClone(scenario));
    p.detail.versions.push({ number, label: "", note, schema_version: 1, created_at: now() });
    p.detail.latest_version = number;
    p.detail.version_count = number;
    p.detail.draft = null;
    p.detail.has_draft = false;
    p.undo = []; // as the server: a new version leaves nothing to undo
  };

  const addPlan = (
    name: string,
    scenario: Scenario = SAMPLE,
    extra: { note?: string; copied_from?: { plan_id: number; version: number } } = {},
  ) => {
    const id = nextId++;
    const t = now();
    const detail: PlanDetail = {
      id,
      name,
      notes: "",
      archived: false,
      created_at: t,
      updated_at: t,
      version_count: 0,
      latest_version: null,
      has_draft: false,
      versions: [],
      draft: null,
      copied_from: extra.copied_from
        ? { ...extra.copied_from, name: plans.get(extra.copied_from.plan_id)?.detail.name ?? null }
        : null,
    };
    plans.set(id, { detail, scenarios: new Map() });
    saveVersion(id, scenario, extra.note);
    return detail;
  };

  const version = (id: number, n: number): VersionDetail => ({
    ...plans.get(id)!.detail.versions[n - 1],
    plan_id: id,
    scenario: plans.get(id)!.scenarios.get(n)!,
  });

  const comparison = (b: { items: { plan_id: number; version: number }[] }) => {
    const columns = b.items.map((it) => `${plans.get(it.plan_id)!.detail.name} v${it.version}`);
    return {
      items: b.items.map((it, i) => ({
        ...it,
        plan_name: plans.get(it.plan_id)!.detail.name,
        label: columns[i],
        strategy: "Baseline",
      })),
      comparison: {
        columns,
        metrics: [
          {
            key: "lifetime_tax",
            label: "Lifetime federal + local tax (less foreign tax credit)",
            unit: "usd",
            better: "lower",
            values: b.items.map((_, i) => String(100000 - i * 10000)),
            winners: [b.items.length - 1],
            weight_key: "tax",
          },
          {
            key: "success_rate",
            label: "Success rate (Monte Carlo, step 12)",
            unit: "share",
            better: null,
            values: b.items.map(() => null),
            winners: [],
            weight_key: null,
          },
        ],
        weights: {
          tax: "1",
          cliff_costs: "1",
          after_tax_value: "1",
          ending_net_worth: "0",
          shortfall_years: "1",
        },
        overall: b.items.map((_, i) => (i === b.items.length - 1 ? "0.0000" : "1.0000")),
        overall_winner: b.items.length - 1,
        reason: `${columns[columns.length - 1]} has the lowest weighted score`,
        method: "scaled",
      },
    };
  };

  const server: FakeServer = {
    plans,
    addPlan,
    saveVersion,
    run: () => json(RESULT),
    diff: null,
    fetchMock: undefined as unknown as MockInstance<typeof fetch>,
    jobs: new Map(),
    optimizerRequests: [],
    simulationRequests: [],
    compareBodies: [],
    recRuns: new Map(),
    recRequests: [],
    recStops: [],
    wizardDraft: null,
  };

  server.fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "http://test");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
    let m: RegExpExecArray | null;

    if (path === "/api/health") return json({ status: "ok", engine_version: "0.0.1" });
    if (path === "/api/wizard-draft") {
      if (method === "PUT") {
        const b = body as { scenario: Scenario; step: number; based_on?: string | null };
        // Like the server: a write based on a copy other than the stored one is refused.
        if ("based_on" in b && (server.wizardDraft?.updated_at ?? null) !== b.based_on)
          return json({ detail: "The unfinished plan was changed in another tab." }, 409);
        wizardStamp += 1;
        const now = `2026-12-29T12:00:${String(wizardStamp % 60).padStart(2, "0")}Z`;
        server.wizardDraft = {
          scenario: b.scenario,
          step: b.step,
          created_at: server.wizardDraft?.created_at ?? now,
          updated_at: now,
        };
        return json(server.wizardDraft);
      }
      if (method === "DELETE") {
        server.wizardDraft = null;
        return new Response(null, { status: 204 });
      }
      return json(server.wizardDraft);
    }
    if (path === "/api/projection/sample") return json(SAMPLE);
    if (path === "/api/projection/run") return server.run();
    if (path === "/api/plans" && method === "GET") {
      const all = url.searchParams.get("include_archived") === "true";
      return json([...plans.values()].map((p) => p.detail).filter((d) => all || !d.archived));
    }
    if (path === "/api/plans" && method === "POST") {
      const b = body as {
        name: string;
        scenario: Scenario;
        note?: string;
        copied_from?: { plan_id: number; version: number };
      };
      return json(addPlan(b.name, b.scenario, b), 201);
    }
    if (path === "/api/plans/import" && method === "POST") {
      const b = body as {
        format?: string;
        plan: { name: string };
        versions: { scenario: Scenario }[];
      };
      if (b.format !== "retirement-planner.plan")
        return json({ detail: [{ loc: ["body", "format"], msg: "not a plan export" }] }, 422);
      const d = addPlan(b.plan.name, b.versions[0].scenario);
      return json(d, 201);
    }
    if ((m = /^\/api\/plans\/(\d+)$/.exec(path))) {
      const p = plans.get(Number(m[1]));
      if (!p) return json({ detail: "plan not found" }, 404);
      if (method === "PATCH") Object.assign(p.detail, body);
      if (method === "DELETE") {
        plans.delete(p.detail.id);
        return new Response(null, { status: 204 });
      }
      return json(p.detail);
    }
    if ((m = /^\/api\/plans\/(\d+)\/draft$/.exec(path))) {
      const p = plans.get(Number(m[1]))!;
      if (method === "PUT") {
        const b = body as { scenario: Scenario; base_version: number };
        const ifMatch = new Headers(init?.headers).get("If-Match");
        if (ifMatch !== null && Number(ifMatch) !== (p.detail.draft_rev ?? 0)) {
          return json(
            { detail: { message: "stale", draft_rev: p.detail.draft_rev ?? 0, plan: p.detail } },
            409,
          );
        }
        // As the server: a draft equal to the version it is based on is no draft.
        const sorted = (v: unknown): string =>
          JSON.stringify(v, (_k, x: unknown) =>
            x && typeof x === "object" && !Array.isArray(x)
              ? Object.fromEntries(Object.entries(x).sort(([a], [z]) => (a < z ? -1 : 1)))
              : x,
          );
        const base = p.scenarios.get(b.base_version ?? p.detail.latest_version ?? 0);
        const back = base !== undefined && sorted(base) === sorted(b.scenario);
        if (back && p.detail.draft === null) return json(p.detail);
        // As the server: a write that leaves the draft as it is changes nothing.
        if (p.detail.draft && sorted(p.detail.draft.scenario) === sorted(b.scenario))
          return json(p.detail);
        (p.undo ??= []).push(p.detail.draft ?? null);
        p.detail.draft_rev = (p.detail.draft_rev ?? 0) + 1;
        p.detail.draft = back
          ? null
          : {
              scenario: b.scenario,
              base_version: b.base_version,
              updated_at: now(),
              rev: p.detail.draft_rev,
            };
        p.detail.has_draft = !back;
      } else {
        if (p.detail.draft) (p.undo ??= []).push(p.detail.draft);
        p.detail.draft = null;
        p.detail.has_draft = false;
        p.detail.draft_rev = (p.detail.draft_rev ?? 0) + 1;
      }
      return json(p.detail);
    }
    if ((m = /^\/api\/plans\/(\d+)\/undo$/.exec(path)) && method === "POST") {
      const p = plans.get(Number(m[1]))!;
      if (!p.undo?.length) return json({ detail: "nothing to undo" }, 409);
      const prior = p.undo.pop()!;
      p.detail.draft_rev = (p.detail.draft_rev ?? 0) + 1;
      p.detail.draft = prior && { ...prior, rev: p.detail.draft_rev, updated_at: now() };
      p.detail.has_draft = prior !== null;
      return json({
        change: { rev: p.detail.draft_rev, source: "ui", summary: "Undid: a change" },
        plan: p.detail,
      });
    }
    if ((m = /^\/api\/plans\/(\d+)\/versions$/.exec(path)) && method === "POST") {
      const id = Number(m[1]);
      const b = body as { scenario: Scenario; note: string };
      saveVersion(id, b.scenario, b.note);
      return json(version(id, plans.get(id)!.detail.latest_version!), 201);
    }
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)$/.exec(path))) {
      if (method === "PATCH") {
        const v = plans.get(Number(m[1]))!.detail.versions[Number(m[2]) - 1];
        const b = body as { note?: string; label?: string };
        if (b.note !== undefined) v.note = b.note;
        if (b.label !== undefined) v.label = b.label;
      }
      return json(version(Number(m[1]), Number(m[2])));
    }
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)\/restore$/.exec(path))) {
      const id = Number(m[1]);
      const n = Number(m[2]);
      saveVersion(id, plans.get(id)!.scenarios.get(n)!, `Restored from version ${n}`);
      return json(version(id, plans.get(id)!.detail.latest_version!), 201);
    }
    if (/^\/api\/plans\/\d+\/versions\/\d+\/run$/.test(path)) return server.run();
    if (/^\/api\/plans\/\d+\/diff$/.test(path)) return json(server.diff);
    if (
      path === "/api/strategies/levers" ||
      /^\/api\/plans\/\d+\/versions\/\d+\/levers$/.test(path)
    )
      return json(LEVERS, path.startsWith("/api/plans") ? 201 : 200);
    if (path === "/api/strategies/compare") {
      const b = body as { a: unknown; b: unknown };
      return json({
        a: { strategy: b.a, summary: RESULT.summary, chosen: null, aca: ACA_A },
        b: {
          strategy: b.b,
          summary: { ...RESULT.summary, strategy: "Proportional", score: "10000" },
          chosen: null,
          aca: ACA_B,
        },
        score_difference: "-1747",
        better: "b",
      });
    }
    if (path === "/api/locations/inspect" && method === "POST")
      return json(inspectPlace(body as LocationProfile));
    if (path === "/api/locations" && method === "GET") return json(LOCATIONS);
    if (path === "/api/locations" && method === "POST")
      return json({ profile: body, builtin: false, unverified: [], assumptions: [] }, 201);
    if (path === "/api/strategies/timelines") return json(TIMELINES);
    if (path === "/api/strategies/early-claim-compare") return json(EARLY_CLAIM);
    if (/^\/api\/plans\/\d+\/versions\/\d+\/early-claim$/.test(path) && method === "POST")
      return json(EARLY_CLAIM, 201);
    if (path === "/api/strategies/social-security/cumulative") return json(CUMULATIVE);
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)\/optimize$/.exec(path)) && method === "POST") {
      server.optimizerRequests.push(body);
      const job = optimizerJob(Number(m[1]), Number(m[2]), body);
      server.jobs.set(job.id, job);
      return json({ ...job, status: "running", result: null }, 202);
    }
    if ((m = /^\/api\/optimizer\/jobs\/(\d+)$/.exec(path))) {
      const job = server.jobs.get(Number(m[1]));
      return job ? json(job) : json({ detail: "not found" }, 404);
    }
    if ((m = /^\/api\/optimizer\/jobs\/(\d+)\/apply$/.exec(path)) && method === "POST") {
      const job = server.jobs.get(Number(m[1]))!;
      const scenario = structuredClone(plans.get(job.plan_id)!.scenarios.get(job.version)!);
      scenario.strategy = job.result!.strategy;
      saveVersion(job.plan_id, scenario, `Optimizer run ${job.id}`);
      job.applied_version = plans.get(job.plan_id)!.detail.latest_version;
      return json(version(job.plan_id, job.applied_version!), 201);
    }
    if (path === "/api/simulation/defaults") return json(SIMULATION_DEFAULTS);
    if (path === "/api/alt-presets") return json(ALT_PRESETS);
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)\/simulate$/.exec(path))) {
      server.simulationRequests.push(body);
      const job = simulationJob(Number(m[1]), Number(m[2]), RESULT);
      return json({ ...job, status: "running", result: null }, 202);
    }
    if (/^\/api\/simulation\/jobs\/\d+$/.test(path)) return json(simulationJob(1, 1, RESULT));
    if (path === "/api/recommend/presets")
      return json({ presets: PRESETS, max_seconds: 300, workers: 1 });
    if ((m = /^\/api\/plans\/(\d+)\/versions\/(\d+)\/recommend$/.exec(path))) {
      server.recRequests.push(body);
      const w = (body as { weights?: RecommendationWeights }).weights ?? PRESETS.balanced;
      const run = recommendationRun(server.recRuns.size + 1, Number(m[1]), Number(m[2]), w);
      server.recRuns.set(run.id, run);
      return json({ ...run, status: "running", result: null }, 202);
    }
    if ((m = /^\/api\/recommend\/jobs\/(\d+)$/.exec(path))) {
      const run = server.recRuns.get(Number(m[1]));
      return run ? json(run) : json({ detail: "not found" }, 404);
    }
    if ((m = /^\/api\/recommend\/jobs\/(\d+)\/stop$/.exec(path)) && method === "POST") {
      const run = server.recRuns.get(Number(m[1]))!;
      server.recStops.push(run.id);
      run.status = "done";
      run.truncated = true;
      return json(run, 202);
    }
    if ((m = /^\/api\/recommend\/jobs\/(\d+)\/diff$/.exec(path))) {
      return Number(m[1]) > 1
        ? json(REC_DIFF)
        : json({ detail: "no earlier finished run to compare" }, 404);
    }
    if ((m = /^\/api\/recommend\/jobs\/(\d+)\/apply$/.exec(path)) && method === "POST") {
      const run = server.recRuns.get(Number(m[1]))!;
      const scenario = structuredClone(plans.get(run.plan_id)!.scenarios.get(run.version)!);
      scenario.recommendation = { weights: run.weights };
      saveVersion(run.plan_id, scenario, `Recommendation run ${run.id}`);
      run.applied_version = plans.get(run.plan_id)!.detail.latest_version;
      return json(version(run.plan_id, run.applied_version!), 201);
    }
    if ((m = /^\/api\/plans\/(\d+)\/recommendations$/.exec(path))) {
      const pid = Number(m[1]);
      return json(
        [...server.recRuns.values()]
          .filter((r) => r.plan_id === pid)
          .reverse()
          .map((r) => ({ ...r, result: null })),
      );
    }
    if (path === "/api/compare") {
      server.compareBodies.push(body);
      return json(comparison(body as { items: { plan_id: number; version: number }[] }));
    }
    if (path === "/api/compare/export") {
      server.compareBodies.push(body);
      return new Response("metric,unit\n", { status: 200 });
    }
    return json({ detail: "Not found" }, 404);
  });

  return server;
}

/** The landing before the Overview page existed: the inputs shown, the Projection results tab
 * selected (`?out=` in the URL wins over the Overview default). Tests of other pages start from it. */
export function legacyLanding() {
  window.localStorage.setItem("rp.navInputs", "1");
  window.history.replaceState(null, "", "/#/plans/1?out=projection");
}

/** Open the side drawer of a list row by the item's name (the row's Edit button). */
export function openDrawer(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Edit ${name}` }));
}

/** The box a new account cannot be added without (its balance), by kind. */
const MAIN_BALANCE: Record<string, RegExp> = {
  employer_plan: /^Employee pre-tax/,
  roth_ira: /^Contributions \(basis\)/,
  alternative: /^Current value/,
};

/** Open "Add an account" and pick a kind ("cash", "roth_ira", ...) in the chooser: the draft opens. */
export function chooseAccountType(kind: string) {
  fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
  const choice = screen.getByRole("group", { name: "What kind of account?" });
  fireEvent.click(choice.querySelector(`[data-kind="${kind}"]`) as HTMLElement);
}

/** Add an account through its draft (input-screens.md §14): pick the type, type the required
 * balance, press "Add account". The drawer closes; open the account with `openDrawer`. */
export function addAccount(kind: string, balance = "0") {
  chooseAccountType(kind);
  const draft = screen.getByRole("dialog", { name: "New account" });
  fireEvent.change(within(draft).getByLabelText(MAIN_BALANCE[kind] ?? /^Balance/), {
    target: { value: balance },
  });
  fireEvent.click(within(draft).getByRole("button", { name: "Add account" }));
}

/** Press a draft's add button ("Add heir") in the open "New …" drawer. */
export function confirmAdd(noun: string) {
  const draft = screen.getByRole("dialog", { name: `New ${noun}` });
  fireEvent.click(within(draft).getByRole("button", { name: `Add ${noun}` }));
}

/** Open the "?" popover of a field (by the field's label text) inside `scope`, and return the
 * popover. Keyboard focus opens it, as it does for a keyboard user. */
export function showHelp(scope: HTMLElement | null, field: string): HTMLElement {
  const root = scope ?? document.body;
  const button = within(root).getByRole("button", { name: `Help: ${field}` });
  fireEvent.focus(button);
  return document.getElementById(button.getAttribute("aria-describedby") as string) as HTMLElement;
}

/** Select an input or output tab on the plan page by the start of its label. */
export function openTab(label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tabs = screen.getAllByRole("tab", { name: new RegExp(`^${escaped}`) });
  // An input tab and a results tab can share a name ("Heirs"): the inputs one wins.
  fireEvent.click(tabs.find((t) => t.closest('[aria-label="Inputs"]')) ?? tabs[0]);
}

/** Select a results tab by the start of its label, even when an input tab shares the name ("Heirs"). */
export function openResultsTab(label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tabs = screen.getAllByRole("tab", { name: new RegExp(`^${escaped}`) });
  fireEvent.click(tabs.find((t) => !t.closest('[aria-label="Inputs"]')) ?? tabs[0]);
}

/** The toolbar's "Save as version N" button (UX I-S5). */
export const SAVE_BUTTON = { name: /^Save as version \d+$/ };

/** A button in the "More save options" menu (note, copy, undo, discard, export); opens it. */
export function saveMenuButton(name: string | RegExp) {
  const toggle = screen.getByRole("button", { name: "More save options" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  return within(document.getElementById("save-menu") as HTMLElement).getByRole("button", { name });
}

/** Version history is a toolbar button, not a sidebar tab. */
export function openHistory() {
  fireEvent.click(
    within(screen.getByRole("form", { name: "Save version" })).getByRole("button", {
      name: "History",
    }),
  );
}

/** The Active strategy panel is collapsed by default: open it before using its controls. */
export async function expandStrategyBar() {
  const toggle = await screen.findByRole("button", { name: "Change strategy", hidden: true });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}

/** Render `ui` inside a fresh QueryClient that does not retry. (A .ts file: source scans skip test*.ts.) */
export function renderWithClient(ui: ReactNode, client?: QueryClient) {
  const c = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: c }, ui));
}

/** jsdom has no matchMedia: stub every query as matching (phone width) or not. setupTests removes it. */
export function setPhone(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

/** A stand-in for EventSource (install with vi.stubGlobal): records the last one and lets a test emit events. */
export class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, ((m: MessageEvent<string>) => void)[]>();
  closed = false;
  constructor(public url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    const m = { data: JSON.stringify(data) } as MessageEvent<string>;
    this.listeners.get(type)?.forEach((fn) => fn(m));
  }
}

/** Recorded fetch calls to `url` (exact path) with `method`; a call with no method counts as GET. */
export function callsTo(server: FakeServer, url: string, method = "GET") {
  return server.fetchMock.mock.calls.filter(
    ([u, init]) =>
      String(u) === url && ((init as RequestInit | undefined)?.method ?? "GET") === method,
  );
}

/** Answer some requests yourself: `handler` returns a Response, or undefined to fall through to the fake server. */
export function intercept(
  server: FakeServer,
  handler: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const real = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(
    async (input, init) => (await handler(input, init)) ?? real(input, init),
  );
}
