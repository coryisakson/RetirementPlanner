import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, showHelp } from "./testServer";

// Synthetic household only.
let latest: Scenario = SAMPLE;

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        latest = s;
        setScenario(s);
      }}
    />
  );
}

function open(initial: Scenario = { ...SAMPLE, locations: [MCCALL] }) {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  const panel = document.getElementById("input-panel-household") as HTMLElement;
  return within(panel).getByRole("group", { name: "Scenario switches" });
}

beforeEach(legacyLanding);

const NEVER = "Never claim Social Security (model retirement without it)";
const EARLY =
  "Claim as early as possible (Age 62) and invest 100% into brokerage/investment account";

test("the card is the first block of the Household tab and holds the plan-level switches", () => {
  const card = open();
  const grid = document.querySelector("#input-panel-household .tab-grid") as HTMLElement;
  expect(grid.firstElementChild).toBe(card);
  expect(within(card).getByLabelText(NEVER)).toBeInTheDocument();
  expect(within(card).getByLabelText(EARLY)).toBeInTheDocument();
  expect(within(card).queryByLabelText("State of domicile")).toBeNull();
});

test("each switch has a one-line description and a ?", () => {
  const card = open();
  expect(card.querySelectorAll(":scope > p.help")).toHaveLength(3);
  for (const name of [NEVER, EARLY, "Reinvest surplus (years when nobody works)"])
    expect(showHelp(card, name).textContent?.length).toBeGreaterThan(20);
});

test("the switches are gone from the Income tab and the Locations tab", () => {
  open();
  for (const id of ["income", "locations"]) {
    const panel = document.getElementById(`input-panel-${id}`) as HTMLElement;
    expect(within(panel).queryByLabelText(NEVER)).toBeNull();
    expect(within(panel).queryByLabelText(EARLY)).toBeNull();
  }
  const loc = document.getElementById("input-panel-locations") as HTMLElement;
  expect(within(loc).getByLabelText("State of domicile")).toBeInTheDocument();
});

test("the two Social Security switches still exclude each other and keep saved values", () => {
  const card = open();
  fireEvent.click(within(card).getByLabelText(EARLY));
  expect(latest.ss_claim_early_reinvest).toBe(true);
  expect(within(card).getByLabelText(NEVER)).toBeDisabled();
  // the mix control shows only while the claim-at-62 box is ticked
  expect(within(card).getByLabelText("Reinvestment account: stocks (%), rest bonds")).toBeVisible();
  fireEvent.click(within(card).getByLabelText(EARLY));
  expect(within(card).queryByLabelText("Reinvestment account: stocks (%), rest bonds")).toBeNull();
  fireEvent.click(within(card).getByLabelText(NEVER));
  expect(latest.never_claim_social_security).toBe(true);
  expect(within(card).getByLabelText(EARLY)).toBeDisabled();
  expect(latest.taxpayer.social_security).toEqual(SAMPLE.taxpayer.social_security);
});
