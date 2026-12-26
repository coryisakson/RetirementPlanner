import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "./api";
import type { OptimizerJob, Scenario, SimulationJob } from "./api";
import MonteCarloPanel from "./MonteCarloPanel";
import OptimizerPanel from "./OptimizerPanel";
import { RESULT, SAMPLE } from "./testFixtures";
import { optimizerJob } from "./testServer";
import { SIMULATION_DEFAULTS, simulationJob } from "./testSimulation";

// Running, failed and request-error states of the two job panels. The done states are covered in
// MonteCarlo.test.tsx and Optimizer.test.tsx.
const saved = { planId: 1, version: 1 };
const scenario: Scenario = { ...SAMPLE, market: { model: "lognormal" } };

beforeEach(() => {
  vi.spyOn(api, "fetchSimulationDefaults").mockResolvedValue(SIMULATION_DEFAULTS);
});
afterEach(() => vi.restoreAllMocks());

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const mcJob = (patch: Partial<SimulationJob>): SimulationJob => ({
  ...simulationJob(1, 1, RESULT),
  result: null,
  ...patch,
});
const optJob = (patch: Partial<OptimizerJob>): OptimizerJob => ({
  ...optimizerJob(1, 1, {}),
  result: null,
  ...patch,
});
const live = (): HTMLElement => document.querySelector('[aria-live="polite"]') as HTMLElement;

test("monte carlo running: disabled button, progress, one fixed polite announcement", async () => {
  const running = mcJob({ status: "running", paths_done: 3, paths_total: 10 });
  vi.spyOn(api, "startSimulation").mockResolvedValue(running);
  vi.spyOn(api, "getSimulationJob").mockResolvedValue(running);
  wrap(<MonteCarloPanel scenario={scenario} onChange={() => {}} saved={saved} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run Monte Carlo" }));
  expect(await screen.findByRole("button", { name: "Running…" })).toBeDisabled();
  expect(await screen.findByText("Progress: 3 of 10 paths")).toBeInTheDocument();
  // The counts live outside the live region, so each poll does not re-announce.
  expect(live()).toHaveTextContent(/^Monte Carlo is running\.$/);
});

test("monte carlo failed job: the server's reason is an alert and the button is back", async () => {
  vi.spyOn(api, "startSimulation").mockResolvedValue(mcJob({ status: "queued" }));
  vi.spyOn(api, "getSimulationJob").mockResolvedValue(
    mcJob({ status: "failed", error: "worker died" }),
  );
  wrap(<MonteCarloPanel scenario={scenario} onChange={() => {}} saved={saved} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run Monte Carlo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Monte Carlo failed: worker died");
  expect(screen.getByRole("button", { name: "Run Monte Carlo" })).toBeEnabled();
  expect(live()).toBeEmptyDOMElement();
});

test("monte carlo start error: the request error is an alert", async () => {
  vi.spyOn(api, "startSimulation").mockRejectedValue(new Error("rules blocked"));
  wrap(<MonteCarloPanel scenario={scenario} onChange={() => {}} saved={saved} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run Monte Carlo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("rules blocked");
});

test("monte carlo idle: editing a field leaves the live region empty", async () => {
  wrap(<MonteCarloPanel scenario={scenario} onChange={() => {}} saved={saved} />);
  await screen.findByRole("button", { name: "Run Monte Carlo" });
  expect(live()).toBeEmptyDOMElement();
  fireEvent.change(screen.getByLabelText("Seed"), { target: { value: "12" } });
  expect(live()).toBeEmptyDOMElement();
});

test("optimizer running: disabled button, progress, one fixed polite announcement", async () => {
  const running = optJob({ status: "running", evaluations: 4, max_evaluations: 40 });
  vi.spyOn(api, "startOptimizer").mockResolvedValue(running);
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(running);
  wrap(<OptimizerPanel scenario={scenario} saved={saved} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  expect(await screen.findByRole("button", { name: "Optimizing…" })).toBeDisabled();
  expect(await screen.findByText(/Progress: 4 of up to 40 runs/)).toBeInTheDocument();
  expect(live()).toHaveTextContent(/^The optimizer is running\.$/);
});

test("optimizer failed job: the server's reason is an alert and the button is back", async () => {
  vi.spyOn(api, "startOptimizer").mockResolvedValue(optJob({ status: "queued" }));
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(
    optJob({ status: "failed", error: "no feasible schedule" }),
  );
  wrap(<OptimizerPanel scenario={scenario} saved={saved} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Optimizer failed: no feasible schedule",
  );
  expect(screen.getByRole("button", { name: "Run optimizer" })).toBeEnabled();
  expect(live()).toBeEmptyDOMElement();
});

test("optimizer start error: the request error is an alert", async () => {
  vi.spyOn(api, "startOptimizer").mockRejectedValue(new Error("version not found"));
  wrap(<OptimizerPanel scenario={scenario} saved={saved} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("version not found");
});

const newer = { planId: 1, version: 2 };
const NOTE = "These results are for version 1; you are on version 2.";

test("optimizer done on an older version: names both versions and confirms before applying", async () => {
  const done = optimizerJob(1, 1, {});
  vi.spyOn(api, "startOptimizer").mockResolvedValue(done);
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(done);
  const apply = vi.spyOn(api, "applyOptimizerJob").mockResolvedValue({ number: 3 } as never);
  wrap(<OptimizerPanel scenario={scenario} saved={newer} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  const result = await screen.findByRole("region", { name: "Optimizer result" });
  expect(screen.getByText(NOTE)).toBeInTheDocument();
  expect(result).toHaveTextContent(/newer saved changes/i);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
  fireEvent.click(screen.getByRole("button", { name: /Apply to plan/ }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("version 1"));
  expect(apply).not.toHaveBeenCalled();
  confirm.mockReturnValueOnce(true);
  fireEvent.click(screen.getByRole("button", { name: /Apply to plan/ }));
  await vi.waitFor(() => expect(apply).toHaveBeenCalledWith(done.id));
});

test("optimizer done on the current version: no confirmation, no warning", async () => {
  const done = optimizerJob(1, 1, {});
  vi.spyOn(api, "startOptimizer").mockResolvedValue(done);
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(done);
  const apply = vi.spyOn(api, "applyOptimizerJob").mockResolvedValue({ number: 2 } as never);
  const confirm = vi.spyOn(window, "confirm");
  wrap(<OptimizerPanel scenario={scenario} saved={saved} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  fireEvent.click(await screen.findByRole("button", { name: /Apply to plan/ }));
  await vi.waitFor(() => expect(apply).toHaveBeenCalled());
  expect(confirm).not.toHaveBeenCalled();
  expect(document.body).not.toHaveTextContent(/newer saved changes/i);
});

test("optimizer running on an older version: the version note shows while it runs", async () => {
  const running = optJob({ status: "running", version: 1 });
  vi.spyOn(api, "startOptimizer").mockResolvedValue(running);
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(running);
  wrap(<OptimizerPanel scenario={scenario} saved={newer} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  expect(await screen.findByText(NOTE)).toBeInTheDocument();
});

test("monte carlo running and done on an older version: the version note shows", async () => {
  const running = mcJob({ status: "running", version: 1 });
  const getJob = vi.spyOn(api, "getSimulationJob").mockResolvedValue(running);
  vi.spyOn(api, "startSimulation").mockResolvedValue(running);
  wrap(<MonteCarloPanel scenario={scenario} onChange={() => {}} saved={newer} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run Monte Carlo" }));
  expect(await screen.findByText(NOTE)).toBeInTheDocument();
  getJob.mockResolvedValue(simulationJob(1, 1, RESULT));
  expect(await screen.findByRole("region", { name: "Monte Carlo results" })).toBeInTheDocument();
  expect(screen.getByText(NOTE)).toBeInTheDocument();
});

test("a failed refetch of a finished optimizer job puts no alert beside its results", async () => {
  const done = optimizerJob(1, 1, {});
  vi.spyOn(api, "startOptimizer").mockResolvedValue(done);
  const get = vi.spyOn(api, "getOptimizerJob").mockResolvedValue(done);
  wrap(<OptimizerPanel scenario={scenario} saved={saved} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  await screen.findByRole("region", { name: "Optimizer result" });
  get.mockRejectedValue(new Error("network down"));
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed refetch of a finished monte carlo job puts no alert beside its results", async () => {
  const done = simulationJob(1, 1, RESULT);
  vi.spyOn(api, "startSimulation").mockResolvedValue(done);
  const get = vi.spyOn(api, "getSimulationJob").mockResolvedValue(done);
  wrap(<MonteCarloPanel scenario={scenario} onChange={() => {}} saved={saved} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run Monte Carlo" }));
  await screen.findByRole("region", { name: "Monte Carlo results" });
  get.mockRejectedValue(new Error("network down"));
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a start error is not shown over a later job failure", async () => {
  const start = vi
    .spyOn(api, "startOptimizer")
    .mockRejectedValueOnce(new Error("rules blocked"))
    .mockResolvedValue(optJob({ status: "queued" }));
  vi.spyOn(api, "getOptimizerJob").mockResolvedValue(optJob({ status: "failed", error: "boom" }));
  wrap(<OptimizerPanel scenario={scenario} saved={saved} real={false} onApplied={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  await screen.findByText("rules blocked");
  fireEvent.click(screen.getByRole("button", { name: "Run optimizer" }));
  await screen.findByText("Optimizer failed: boom");
  expect(start).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("rules blocked")).toBeNull();
});
