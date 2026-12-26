import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "./api";
import type { OptimizerResult, SimulationResult } from "./api";
import { monteCarloLead, optimizerTrade } from "./jobSummaries";
import MonteCarloPanel from "./MonteCarloPanel";
import OptimizerPanel from "./OptimizerPanel";
import { RESULT, SAMPLE } from "./testFixtures";
import { optimizerJob } from "./testServer";
import { SIMULATION_DEFAULTS, simulationJob } from "./testSimulation";

const base = optimizerJob(1, 1, {}).result!;

/** An optimizer result with chosen before/after figures. */
function opt(
  tax: [string, string],
  heirs: [string | null, string | null] = ["1000000", "1000000"],
  heirsReal: [string | null, string | null] = ["800000", "800000"],
  ending: [string, string] = ["900000", "900000"],
): OptimizerResult {
  return {
    ...base,
    before: {
      ...base.before,
      lifetime_federal_tax: tax[0],
      net_to_heirs: heirs[0],
      net_to_heirs_real: heirsReal[0],
      after_tax_ending_balance: ending[0],
    },
    after: {
      ...base.after,
      lifetime_federal_tax: tax[1],
      net_to_heirs: heirs[1],
      net_to_heirs_real: heirsReal[1],
      after_tax_ending_balance: ending[1],
    },
  };
}

test("optimizer trade: tax down, heirs up", () => {
  expect(optimizerTrade(opt(["260000", "225000"], ["1000000", "1040000"]), false)).toBe(
    "Compared with the plan as entered, the optimized schedule lowers lifetime federal tax by $35,000 (nominal dollars), and raises net to heirs by $40,000 (nominal dollars).",
  );
});

test("optimizer trade: tax down, heirs down reads as a trade ('but')", () => {
  expect(optimizerTrade(opt(["260000", "225000"], ["1000000", "990000"]), false)).toBe(
    "Compared with the plan as entered, the optimized schedule lowers lifetime federal tax by $35,000 (nominal dollars), but lowers net to heirs by $10,000 (nominal dollars).",
  );
});

test("optimizer trade: tax up, heirs up", () => {
  expect(optimizerTrade(opt(["200000", "230000"], ["1000000", "1100000"]), false)).toBe(
    "Compared with the plan as entered, the optimized schedule raises lifetime federal tax by $30,000 (nominal dollars), and raises net to heirs by $100,000 (nominal dollars).",
  );
});

test("optimizer trade: no change is said as unchanged, not as a signed zero", () => {
  const out = optimizerTrade(opt(["250000", "250000"], ["1000000", "1000000"]), false);
  expect(out).toContain("leaves lifetime federal tax unchanged at $250,000");
  expect(out).toContain("leaves net to heirs unchanged at $1,000,000");
  expect(out).not.toMatch(/-\$0|\+\$0/);
});

test("optimizer trade: real dollars use the real heirs figures, tax stays nominal", () => {
  const out = optimizerTrade(
    opt(["260000", "225000"], ["1000000", "1040000"], ["800000", "850000"]),
    true,
  );
  expect(out).toContain("raises net to heirs by $50,000 (real dollars)");
  expect(out).toContain("lowers lifetime federal tax by $35,000 (nominal dollars)");
});

test("optimizer trade: no heirs figure falls back to the after-tax ending balance, nominal", () => {
  const out = optimizerTrade(
    opt(["260000", "225000"], [null, null], [null, null], ["900000", "870000"]),
    true,
  );
  expect(out).toContain("but lowers after-tax ending balance by $30,000 (nominal dollars)");
});

const sim = (patch: Partial<SimulationResult["main"]>): SimulationResult => {
  const r = simulationJob(1, 1, RESULT).result!;
  return { ...r, main: { ...r.main, ...patch } };
};

test("monte carlo lead: success rate means 'never ran short', with path count and median", () => {
  const lead = monteCarloLead(sim({ success_rate: "0.942", paths: 1000 }));
  expect(lead.paths).toMatch(/^94\.2% of 1,000 simulated paths never ran short; /);
  expect(lead.paths).toContain("the median path ends with $1,100,000 (start-year dollars)");
  expect(lead.contrast).toMatch(/fixed-return projection .* different calculation/);
  expect(lead.contrast).toMatch(/assumptions, not forecasts/);
});

test("monte carlo lead: all and none of the paths", () => {
  expect(monteCarloLead(sim({ success_rate: "1", paths: 200 })).paths).toMatch(
    /^100\.0% of 200 simulated paths never ran short/,
  );
  expect(monteCarloLead(sim({ success_rate: "0", paths: 1 })).paths).toMatch(
    /^0\.0% of 1 simulated paths never ran short/,
  );
});

// --- the panels: lead sentence, trace behind a details, focus on finish ---------------------
const saved = { planId: 1, version: 1 };

beforeEach(() => {
  vi.spyOn(api, "fetchSimulationDefaults").mockResolvedValue(SIMULATION_DEFAULTS);
});
afterEach(() => vi.restoreAllMocks());

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function optimizer(real = false) {
  vi.spyOn(api, "startOptimizer").mockResolvedValue(optimizerJob(1, 1, {}));
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(optimizerJob(1, 1, {}));
  return (
    <OptimizerPanel scenario={SAMPLE} saved={saved} real={real} onApplied={() => {}} />
  );
}

test("optimizer result leads with the trade and keeps the search trace behind a details", async () => {
  wrap(optimizer());
  screen.getByRole("button", { name: "Run optimizer" }).click();
  const result = await screen.findByRole("region", { name: "Optimizer result" });
  const lead = screen.getByTestId("optimizer-trade");
  expect(lead).toHaveTextContent(/lowers lifetime federal tax by \$35,000 \(nominal dollars\)/);
  const trace = screen.getByTestId("optimizer-reason").closest("details")!;
  expect(trace.querySelector("summary")).toHaveTextContent("Search trace");
  expect(trace).not.toHaveAttribute("open");
  expect(result.contains(lead)).toBe(true);
  expect(lead.closest("details")).toBeNull();
});

test("optimizer: focus moves to the result heading when the job finishes", async () => {
  wrap(optimizer());
  screen.getByRole("button", { name: "Run optimizer" }).click();
  const heading = await screen.findByRole("heading", { name: "Optimizer result" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(heading).toHaveAttribute("tabindex", "-1");
});

test("optimizer: focus the reader moved elsewhere is left alone", async () => {
  wrap(
    <>
      <input aria-label="Elsewhere" />
      {optimizer()}
    </>,
  );
  screen.getByRole("button", { name: "Run optimizer" }).click();
  screen.getByLabelText("Elsewhere").focus();
  const heading = await screen.findByRole("heading", { name: "Optimizer result" });
  await new Promise((r) => setTimeout(r, 50));
  expect(heading).not.toHaveFocus();
  expect(screen.getByLabelText("Elsewhere")).toHaveFocus();
});

test("optimizer: no focus change when the reader has left the tab (panel hidden)", async () => {
  wrap(<div hidden>{optimizer()}</div>);
  // The hidden panel's button is still clickable from the test.
  screen.getByRole("button", { name: "Run optimizer", hidden: true }).click();
  const heading = await screen.findByRole("heading", { name: "Optimizer result", hidden: true });
  await new Promise((r) => setTimeout(r, 50));
  expect(heading).not.toHaveFocus();
});

function monteCarlo() {
  const job = simulationJob(1, 1, RESULT);
  vi.spyOn(api, "startSimulation").mockResolvedValue(job);
  vi.spyOn(api, "getSimulationJob").mockResolvedValue(job);
  return (
    <MonteCarloPanel
      scenario={{ ...SAMPLE, market: { model: "lognormal" } }}
      onChange={() => {}}
      saved={saved}
    />
  );
}

test("monte carlo result leads with the success sentence and the fixed-return contrast", async () => {
  wrap(monteCarlo());
  screen.getByRole("button", { name: "Run Monte Carlo" }).click();
  const lead = await screen.findByTestId("mc-lead");
  expect(lead).toHaveTextContent(
    "82.5% of 2 simulated paths never ran short; the median path ends with $1,100,000 (start-year dollars).",
  );
  expect(screen.getByTestId("mc-lead-note")).toHaveTextContent(/different calculation/);
});

test("monte carlo: focus moves to the result heading when the job finishes", async () => {
  wrap(monteCarlo());
  screen.getByRole("button", { name: "Run Monte Carlo" }).click();
  const heading = await screen.findByRole("heading", { name: "Monte Carlo results" });
  await waitFor(() => expect(heading).toHaveFocus());
});

test("monte carlo: a finished result that was not started here does not take focus", async () => {
  const job = simulationJob(1, 1, RESULT);
  vi.spyOn(api, "startSimulation").mockResolvedValue(job);
  vi.spyOn(api, "getSimulationJob").mockResolvedValue(job);
  wrap(
    <MonteCarloPanel
      scenario={{ ...SAMPLE, market: { model: "lognormal" } }}
      onChange={() => {}}
      saved={saved}
    />,
  );
  // No click: nothing starts, so nothing finishes and nothing is focused.
  await screen.findByRole("button", { name: "Run Monte Carlo" });
  expect(document.body).toHaveFocus();
});
