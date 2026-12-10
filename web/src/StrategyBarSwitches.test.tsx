import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Scenario } from "./api";
import ProjectionPage from "./ProjectionPage";
import { STRATEGY_GLOSSARY } from "./strategyGlossaryData";
import { strategyLabel } from "./StrategyBar";
import { StrategyHarness } from "./StrategyHarness";
import { MCCALL, SAMPLE } from "./testFixtures";
import { expandStrategyBar, fakeServer, legacyLanding, showHelp } from "./testServer";

// Synthetic household only.
let latest: Scenario = SAMPLE;

async function open(initial: Scenario = { ...SAMPLE, locations: [MCCALL] }) {
  fakeServer();
  window.localStorage.clear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StrategyHarness initial={initial} onChange={(s) => (latest = s)} />
    </QueryClientProvider>,
  );
  await expandStrategyBar();
  return {
    ss: screen.getByRole("group", { name: "Social Security" }),
    surplus: screen.getByRole("group", { name: "Surplus" }),
  };
}

beforeEach(legacyLanding);

const NEVER = "Never claim Social Security (model retirement without it)";
const EARLY =
  "Claim as early as possible (Age 62) and invest 100% into brokerage/investment account";
const SURPLUS = "Reinvest surplus (years when nobody works)";
const MIX = "Reinvestment account: stocks (%), rest bonds";

test("the expanded bar has a Social Security group and a Surplus group holding the switches", async () => {
  const { ss, surplus } = await open();
  expect(within(ss).getByLabelText(NEVER)).toBeInTheDocument();
  expect(within(ss).getByLabelText(EARLY)).toBeInTheDocument();
  expect(within(surplus).getByLabelText(SURPLUS)).toBeInTheDocument();
  expect(within(surplus).getByText(/is spent \(shown as extra spending\)/)).toBeInTheDocument();
});

test("the switches are gone from the Household tab", async () => {
  await open();
  const panel = document.getElementById("input-panel-household") as HTMLElement;
  expect(within(panel).queryByRole("group", { name: "Scenario switches" })).toBeNull();
  for (const name of [NEVER, EARLY, SURPLUS])
    expect(within(panel).queryByLabelText(name)).toBeNull();
});

test("each switch has a one-line description and a ?", async () => {
  const { ss, surplus } = await open();
  for (const [group, name] of [
    [ss, NEVER],
    [ss, EARLY],
    [surplus, SURPLUS],
  ] as const)
    expect(showHelp(group, name).textContent?.length).toBeGreaterThan(20);
});

test("the two Social Security switches still exclude each other and keep saved values", async () => {
  const { ss } = await open();
  fireEvent.click(within(ss).getByLabelText(EARLY));
  expect(latest.ss_claim_early_reinvest).toBe(true);
  expect(within(ss).getByLabelText(NEVER)).toBeDisabled();
  // the mix control shows only while the claim-at-62 box is ticked
  expect(within(ss).getByLabelText(MIX)).toBeVisible();
  fireEvent.click(within(ss).getByLabelText(EARLY));
  expect(within(ss).queryByLabelText(MIX)).toBeNull();
  fireEvent.click(within(ss).getByLabelText(NEVER));
  expect(latest.never_claim_social_security).toBe(true);
  expect(within(ss).getByLabelText(EARLY)).toBeDisabled();
  expect(latest.taxpayer.social_security).toEqual(SAMPLE.taxpayer.social_security);
});

test("the one-line summary reflects each switch, in the control order", () => {
  const base: Scenario = {
    ...SAMPLE,
    never_claim_social_security: false,
    ss_claim_early_reinvest: false,
    reinvest_surplus: false,
  };
  const plain = strategyLabel(base);
  expect(plain).toContain("SS 67");
  expect(plain).not.toMatch(/invested|no Social Security/);
  const never = strategyLabel({ ...base, never_claim_social_security: true });
  expect(never).toContain("no Social Security");
  expect(never).not.toContain("SS 67");
  const early = strategyLabel({ ...base, ss_claim_early_reinvest: true });
  expect(early).toContain("SS 62, invested");
  expect(early).not.toContain("SS 67");
  const surplus = strategyLabel({ ...base, reinvest_surplus: true });
  expect(surplus).toContain("SS 67 · surplus invested");
  const parts = strategyLabel({ ...base, ss_claim_early_reinvest: true, reinvest_surplus: true })
    .split(" · ")
    .slice(-3);
  expect(parts.slice(0, 2)).toEqual(["SS 62, invested", "surplus invested"]);
});

test("the glossary has an entry for each switch", async () => {
  await open();
  expect(Object.keys(STRATEGY_GLOSSARY.switches).sort()).toEqual([
    "aca_cliff",
    "claim_early",
    "never_claim",
    "reinvest_surplus",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "What do these mean?" }));
  const dialog = screen.getByRole("dialog", { name: "Strategy glossary" });
  const section = within(dialog).getByRole("region", { name: "Plan switches" });
  expect(within(section).getAllByRole("term")).toHaveLength(4);
});

test("changing a switch re-runs the projection with the scenario field", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/plans/1");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  await expandStrategyBar();
  const surplus = await screen.findByRole("group", { name: "Surplus" });
  fireEvent.click(within(surplus).getByLabelText(SURPLUS));
  await waitFor(() => {
    const posts = server.fetchMock.mock.calls.filter(
      ([u, init]) =>
        String(u) === "/api/projection/run" && (init as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(1);
    const sent = JSON.parse(String((posts[0][1] as RequestInit).body)) as Scenario;
    expect(sent.reinvest_surplus).toBe(true);
  });
});

const CLIFF = "ACA 400% FPL subsidy cliff (law scenario)";

test("the law scenario select lives in a Tax law assumptions group and is gone from Health", async () => {
  await open();
  const law = screen.getByRole("group", { name: "Tax law assumptions" });
  const select = within(law).getByLabelText(CLIFF) as HTMLSelectElement;
  expect(select.value).toBe("rules");
  expect(showHelp(law, CLIFF).textContent?.length).toBeGreaterThan(20);
  fireEvent.change(select, { target: { value: "off" } });
  expect(latest.law?.aca_subsidy_cliff).toBe(false);
  fireEvent.change(select, { target: { value: "on" } });
  expect(latest.law?.aca_subsidy_cliff).toBe(true);
  fireEvent.change(select, { target: { value: "rules" } });
  expect(latest.law?.aca_subsidy_cliff).toBeNull();
  const health = document.getElementById("input-panel-health") as HTMLElement;
  expect(within(health).queryByLabelText(CLIFF)).toBeNull();
});

test("the summary says ACA cliff on/off only when the law is overridden", () => {
  expect(strategyLabel({ ...SAMPLE, law: undefined })).not.toContain("ACA cliff");
  expect(strategyLabel({ ...SAMPLE, law: { aca_subsidy_cliff: null } })).not.toContain("ACA cliff");
  expect(strategyLabel({ ...SAMPLE, law: { aca_subsidy_cliff: true } })).toContain("ACA cliff on");
  const off = strategyLabel({
    ...SAMPLE,
    law: { aca_subsidy_cliff: false },
    reinvest_surplus: true,
  });
  expect(off).toContain("surplus invested · ACA cliff off");
});
