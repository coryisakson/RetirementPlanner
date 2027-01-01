import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import * as api from "./api";
import ProjectionPage from "./ProjectionPage";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openTab, renderWithClient } from "./testServer";
import { simulationJob } from "./testSimulation";

beforeEach(legacyLanding);

test("a running Monte Carlo job shows in the header, not only in the Menu drawer", async () => {
  fakeServer().addPlan("Synthetic plan", { ...SAMPLE, market: { model: "lognormal" } });
  const running = { ...simulationJob(1, 1, RESULT), status: "running" as const, result: null };
  vi.spyOn(api, "startSimulation").mockResolvedValue(running);
  vi.spyOn(api, "getSimulationJob").mockResolvedValue(running);
  renderWithClient(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  const header = screen.getByRole("region", { name: "Plan overview" });
  expect(within(header).queryByTestId("ov-job")).toBeNull();

  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Run Monte Carlo" }));
  expect(await within(header).findByTestId("ov-job")).toHaveTextContent("Monte Carlo running");
});
