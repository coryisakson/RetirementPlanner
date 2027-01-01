import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { RecommendRequest } from "./api";
import ProjectionPage from "./ProjectionPage";
import { PRESETS, recommendationRun } from "./testRecommend";
import {
  SAVE_BUTTON,
  fakeServer,
  legacyLanding,
  openTab,
  showHelp,
  renderWithClient,
} from "./testServer";

beforeEach(legacyLanding);

function wrap(ui: React.ReactNode) {
  return renderWithClient(ui);
}

test("recommendations: weights saved with the plan, run, cards, history diff and apply", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Ideas");
  const panel = await screen.findByRole("region", { name: "Recommendations panel" });
  expect(
    within(panel).getByText(/Planning estimates, not personalised financial advice/),
  ).toBeInTheDocument();

  // A preset fills the weights; the edit is a plan input, saved with the next version.
  const weights = await within(panel).findByRole("group", { name: "Recommendation weights" });
  fireEvent.change(within(weights).getByLabelText("Preset"), {
    target: { value: "safety_first" },
  });
  expect(within(weights).getByRole("group", { name: "Success rate" })).toHaveTextContent("A lot");
  expect(within(panel).getByText(/Save the plan first/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", SAVE_BUTTON));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  expect(server.plans.get(1)!.scenarios.get(2)!.recommendation).toMatchObject({
    preset: "safety_first",
    weights: PRESETS.safety_first,
  });

  const again = await screen.findByRole("region", { name: "Recommendations panel" });
  fireEvent.click(within(again).getByRole("button", { name: "Run recommendations" }));
  const result = await within(again).findByRole("region", { name: "Recommendations" });
  expect((server.recRequests[0] as RecommendRequest).weights).toEqual(PRESETS.safety_first);

  // Working years: the chosen setting, runner-up, gap and the math.
  const roth = within(result).getByRole("article", {
    name: "Alex 401(k): pre-tax vs Roth share of the employee deferral",
  });
  expect(roth).toHaveTextContent("100% Roth, 0% pre-tax");
  expect(roth).toHaveTextContent("Runner-up: 20% Roth; score gap 0.020000 (2.25%)");
  expect(within(roth).getByRole("table", { name: /Candidates:/ })).toHaveTextContent("95.0%");
  expect(
    within(result).getByRole("article", {
      name: "Alex 401(k): after-tax contributions (mega-backdoor)",
    }),
  ).toHaveTextContent("Not applicable: the plan does not allow after-tax contributions");
  expect(
    within(result).getByRole("article", { name: "Early-retirement bridge" }),
  ).toHaveTextContent("No bridge needed");

  // Retirement: one card per location with its decisions, spending in its currency and cliffs.
  const card = within(result).getByRole("region", { name: "Retirement at McCall, Idaho" });
  const ss = within(card).getByRole("article", { name: "Alex: Social Security claiming age" });
  expect(ss).toHaveTextContent("Close call");
  expect(card).toHaveTextContent("cash bucket: 2 years of spending: 220,000 USD");
  expect(card).toHaveTextContent("ACA subsidy cliff");

  // A second run: both stay listed; the diff shows decision-level changes.
  fireEvent.click(within(again).getByRole("button", { name: "Run recommendations" }));
  const history = await within(again).findByRole("list", { name: "Recommendation history" });
  await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(2));
  const newest = within(history).getAllByRole("listitem")[0];
  fireEvent.click(within(newest).getByRole("button", { name: "Diff vs previous" }));
  const diff = await within(again).findByRole("table", { name: "Recommendation diff" });
  expect(diff).toHaveTextContent("fixed spending");
  expect(diff).toHaveTextContent("guardrails");

  // Apply (the second run, now shown) saves a new version.
  const shown = within(again).getByRole("region", { name: "Recommendations" });
  fireEvent.click(await within(shown).findByRole("button", { name: "Apply as new version" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(3));
});

test("recommendations: every weight and the floor have help, and the panel has an explainer", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Ideas");
  const panel = await screen.findByRole("region", { name: "Recommendations panel" });
  expect(within(panel).getByText("How this works")).toBeInTheDocument();
  const weights = await within(panel).findByRole("group", { name: "Recommendation weights" });
  expect(within(weights).getByRole("group", { name: "Success rate" })).toBeInTheDocument();
  expect(showHelp(weights, "Success rate")).toHaveTextContent(/Raising it/);
  expect(showHelp(weights, "Value to heirs")).toHaveTextContent(/Raising it/);
  expect(showHelp(weights, "Success-rate floor (%; blank: none)")).toHaveTextContent(/hard floor/);
});

test("editing the recommendation weights does not rerun the projection", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const runs = () =>
    fetchSpy.mock.calls.filter(
      ([u, init]) =>
        /\/api\/(projection\/run|plans\/\d+\/versions\/\d+\/run)/.test(String(u)) &&
        (init as RequestInit | undefined)?.method === "POST",
    ).length;
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  await waitFor(() => expect(runs()).toBeGreaterThanOrEqual(0));
  openTab("Ideas");
  const panel = await screen.findByRole("region", { name: "Recommendations panel" });
  // Let the run on open settle, then count.
  await new Promise((r) => setTimeout(r, 900));
  const before = runs();
  const weights = await within(panel).findByRole("group", { name: "Recommendation weights" });
  fireEvent.click(within(weights).getByRole("button", { name: "More: Success rate" }));
  fireEvent.change(within(weights).getByLabelText("Preset"), {
    target: { value: "safety_first" },
  });
  await new Promise((r) => setTimeout(r, 1000)); // longer than the rerun debounce
  expect(runs()).toBe(before);
  // The edit is still an unsaved plan change.
  expect(screen.getByRole("button", SAVE_BUTTON)).toBeEnabled();
});

test("recommendations: a run still going is picked up on load and can be stopped", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const run = recommendationRun(1, 1, 1, PRESETS.balanced);
  run.status = "running";
  run.result = null;
  run.evaluations = 7;
  server.recRuns.set(1, run);
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Ideas");
  const panel = await screen.findByRole("region", { name: "Recommendations panel" });
  expect(
    await within(panel).findByText(/7 of up to .* candidates · elapsed \d+:\d\d/),
  ).toBeVisible();
  expect(within(panel).getByText(/keeps running on the server if you leave/)).toBeVisible();
  expect(within(panel).getByRole("button", { name: "Searching…" })).toBeDisabled();
  fireEvent.click(within(panel).getByRole("button", { name: /Stop and use what is found/ }));
  await waitFor(() => expect(server.recStops).toEqual([1]));
  await waitFor(() =>
    expect(within(panel).getByRole("button", { name: "Run recommendations" })).toBeEnabled(),
  );
});
