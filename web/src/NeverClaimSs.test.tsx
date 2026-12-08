import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { SAMPLE } from "./testFixtures";
import { fakeServer, openTab, showHelp } from "./testServer";

let latest: Scenario | null = null;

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

afterEach(() => vi.restoreAllMocks());

function open(initial: Scenario = SAMPLE) {
  latest = null;
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  openTab("Household");
}

const LABEL = "Never claim Social Security (model retirement without it)";

test("the never-claim checkbox round-trips and keeps the entered PIA and claim age", () => {
  open();
  const box = screen.getByLabelText(LABEL);
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  expect(latest!.never_claim_social_security).toBe(true);
  expect(latest!.taxpayer.social_security).toEqual(SAMPLE.taxpayer.social_security);
  expect(screen.getByLabelText(LABEL)).toBeChecked();
  fireEvent.click(screen.getByLabelText(LABEL));
  expect(latest!.never_claim_social_security).toBe(false);
  expect(showHelp(null, LABEL)).toHaveTextContent(
    "No Social Security is paid to anyone, including spouse and survivor benefits. " +
      "Your PIA and claim ages stay saved; untick to use them again.",
  );
});

test("per-person PIA and claim-age fields are disabled while ticked, enabled when unticked", () => {
  open({ ...SAMPLE, never_claim_social_security: true });
  openTab("Income and Social Security"); // the switch is on Household; the fields it locks here
  const fields = () =>
    screen
      .getAllByRole("group", { name: /wages and Social Security/ })
      .flatMap((g) => [
        ...within(g).getAllByLabelText(/Social Security PIA, monthly/),
        ...within(g).queryAllByLabelText("Claim age (years)"),
        ...within(g).queryAllByLabelText("and months"),
      ]);
  expect(fields().length).toBeGreaterThan(0);
  for (const f of fields()) expect(f).toBeDisabled();
  expect(
    screen.getAllByText(/ignored while Social Security is switched off/).length,
  ).toBeGreaterThan(0);
  fireEvent.click(screen.getByLabelText(LABEL));
  for (const f of fields()) expect(f).toBeEnabled();
  expect(screen.queryByText(/ignored while Social Security is switched off/)).toBeNull();
});
