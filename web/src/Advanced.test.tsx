import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, SAMPLE, SULMONA } from "./testFixtures";
import { fakeServer, legacyLanding, openTab } from "./testServer";

// Synthetic household only.
let counts: Record<string, number> = {};

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm scenario={scenario} onChange={setScenario} onInvalid={(c) => (counts = c)} />
  );
}

function open(initial: Scenario = SAMPLE) {
  counts = {};
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
}

beforeEach(legacyLanding);

const fold = (title: RegExp) => screen.getByText(title).closest("details") as HTMLDetailsElement;

test("the health fold is collapsed by default and holds the rarely edited fields", () => {
  open();
  openTab("Health and cliffs");
  const health = fold(/^Advanced: poverty-level size/);
  expect(health.open).toBe(false);
  expect(
    within(health).getByLabelText("Household size for FPL (blank: the people in the plan)"),
  ).toBeInTheDocument();
  // The law scenario moved to the Active strategy bar.
  expect(screen.queryByLabelText("ACA 400% FPL subsidy cliff (law scenario)")).toBeNull();
  // The everyday fields stay outside it.
  expect(
    within(health).queryByLabelText("Household out-of-pocket medical per year (today's $)"),
  ).toBeNull();
  expect(
    screen.getByLabelText("Household out-of-pocket medical per year (today's $)"),
  ).toBeInTheDocument();
});

test("opening a fold is remembered", async () => {
  open();
  openTab("Health and cliffs");
  fireEvent.click(fold(/^Advanced: poverty-level size/).querySelector("summary") as HTMLElement);
  expect(fold(/^Advanced: poverty-level size/).open).toBe(true);
  // the toggle event is dispatched after the click
  await waitFor(() => expect(window.localStorage.getItem("rp.advanced.health")).toBe("1"));
  cleanup();
  open();
  expect(fold(/^Advanced: poverty-level size/).open).toBe(true);
});

test("a rejected field in a collapsed fold is still counted for the tab badge", () => {
  open();
  openTab("Health and cliffs");
  const health = fold(/^Advanced: poverty-level size/);
  expect(health.open).toBe(false);
  fireEvent.change(
    within(health).getByLabelText("Household size for FPL (blank: the people in the plan)"),
    { target: { value: "99" } }, // the field allows 1 to 20
  );
  expect(counts.health).toBe(1);
  fireEvent.change(
    within(health).getByLabelText("Household size for FPL (blank: the people in the plan)"),
    { target: { value: "2" } },
  );
  expect(counts.health).toBeUndefined();
});

test("the taxable yields, exchange rates and living costs are folded away too", () => {
  open({ ...SAMPLE, locations: [MCCALL, SULMONA] });
  openTab("Accounts and 401(k)s");
  fireEvent.click(screen.getByRole("button", { name: "Edit Joint brokerage" }));
  const yields = fold(/^Advanced: dividends and gains paid out/);
  expect(yields.open).toBe(false);
  expect(within(yields).getByLabelText("Average dividend yield (%)")).toBeInTheDocument();
  openTab("Where you live");
  // L-S3: an empty exchange rate is not folded: it is asked for on the place's card.
  expect(screen.getByLabelText("US dollars per EUR").closest("details")).toBeNull();
  // L-S5: living costs are a percent on each place's card, under "About your household here".
  expect(screen.queryByText(/^Advanced: living costs/)).toBeNull();
  for (const box of screen.getAllByLabelText(/: living costs here vs your spending \(%\)$/))
    expect(box.closest("details")).toBeNull();
});
