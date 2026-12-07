import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { EarlyClaimPanel } from "./StrategyViews";
import { SAMPLE } from "./testFixtures";
import { fakeServer, openTab } from "./testServer";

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

const wrap = (node: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {node}
  </QueryClientProvider>
);

function openForm(initial: Scenario = SAMPLE) {
  latest = null;
  fakeServer();
  render(wrap(<Harness initial={initial} />));
  openTab("Income and Social Security");
}

const EARLY =
  "Claim as early as possible (Age 62) and invest 100% into brokerage/investment account";
const NEVER = "Never claim Social Security (model retirement without it)";
const LOCK_NOTE = "Locked to 62 while this is on; your saved claim age is kept";

test("the early-claim checkbox round-trips and keeps the saved claim age", () => {
  openForm();
  const box = screen.getByLabelText(EARLY);
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  expect(latest!.ss_claim_early_reinvest).toBe(true);
  expect(latest!.taxpayer.social_security).toEqual(SAMPLE.taxpayer.social_security);
  expect(screen.getByLabelText(EARLY)).toBeChecked();
  fireEvent.click(screen.getByLabelText(EARLY));
  expect(latest!.ss_claim_early_reinvest).toBe(false);
  expect(screen.getByText(/the benefit is reduced for the early claim/)).toBeInTheDocument();
  expect(screen.getByText(/earnings test/)).toBeInTheDocument();
});

test("claim-age fields show 62 and are locked while on, then show the saved age again", () => {
  openForm({ ...SAMPLE, ss_claim_early_reinvest: true });
  const group = () => screen.getByRole("group", { name: "Taxpayer wages and Social Security" });
  const years = () => within(group()).getByLabelText("Claim age (years)") as HTMLInputElement;
  const months = () => within(group()).getByLabelText("and months") as HTMLInputElement;
  expect(years().value).toBe("62");
  expect(months().value).toBe("0");
  expect(years()).toBeDisabled();
  expect(months()).toBeDisabled();
  expect(screen.getAllByText(LOCK_NOTE).length).toBeGreaterThan(0);
  // the PIA stays editable and the saved claim age is untouched
  expect(within(group()).getByLabelText(/Social Security PIA, monthly/)).toBeEnabled();
  fireEvent.click(screen.getByLabelText(EARLY));
  expect(latest!.taxpayer.social_security!.claim_age_years).toBe(67);
  expect(years().value).toBe("67");
  expect(years()).toBeEnabled();
  expect(screen.queryByText(LOCK_NOTE)).toBeNull();
});

test("never-claim and claim-at-62 disable each other", () => {
  openForm({ ...SAMPLE, ss_claim_early_reinvest: true });
  expect(screen.getByLabelText(NEVER)).toBeDisabled();
  expect(screen.getByLabelText(EARLY)).toBeEnabled();
  fireEvent.click(screen.getByLabelText(EARLY));
  expect(screen.getByLabelText(NEVER)).toBeEnabled();
  fireEvent.click(screen.getByLabelText(NEVER));
  expect(latest!.never_claim_social_security).toBe(true);
  expect(screen.getByLabelText(EARLY)).toBeDisabled();
});

const COMPARE = "Compare: claim at 62 and reinvest vs spend directly";

test("the comparison renders the table rows, breakeven text, and n/a past the plan", async () => {
  fakeServer();
  render(wrap(<EarlyClaimPanel scenario={SAMPLE} />));
  fireEvent.click(screen.getByRole("button", { name: COMPARE }));
  const table = await screen.findByRole("table", { name: "Claim at 62 and reinvest vs baseline" });
  const rows = within(table).getAllByRole("row");
  expect(rows.map((r) => within(r).queryAllByRole("rowheader")[0]?.textContent)).toEqual([
    undefined,
    "Early claim & reinvest",
    "Baseline (spend directly)",
    "Difference",
  ]);
  const early = within(rows[1])
    .getAllByRole("cell")
    .map((c) => c.textContent);
  expect(early).toEqual(["$1,100,000", "$1,300,000", "n/a", "$280,000", "1", "66"]);
  const base = within(rows[2])
    .getAllByRole("cell")
    .map((c) => c.textContent);
  expect(base).toEqual(["$1,000,000", "$1,400,000", "n/a", "$300,000", "0", "—"]);
  const diff = within(rows[3])
    .getAllByRole("cell")
    .map((c) => c.textContent);
  expect(diff).toEqual(["+$100,000", "-$100,000", "n/a", "-$20,000", "1", "—"]);
  expect(screen.getByTestId("early-claim-breakeven")).toHaveTextContent(
    "Breakeven age: 66; the baseline overtakes at age 80",
  );
  expect(screen.getByTestId("early-claim-note")).toHaveTextContent(/age 75: \$1,100,000/);
  expect(
    screen.getByRole("figure", { name: /claim at 62 and reinvest vs baseline/ }),
  ).toBeInTheDocument();
});

test("a plan that never breaks even says so", async () => {
  const server = fakeServer();
  const never = { breakeven_age: null, overtaken_age: null };
  const real = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) => {
    const res = await real(input, init);
    if (String(input) !== "/api/strategies/early-claim-compare") return res;
    return new Response(JSON.stringify({ ...(await res.json()), ...never }), { status: 200 });
  });
  render(wrap(<EarlyClaimPanel scenario={SAMPLE} />));
  fireEvent.click(screen.getByRole("button", { name: COMPARE }));
  expect(await screen.findByTestId("early-claim-breakeven")).toHaveTextContent(
    "Breakeven age: never within the plan",
  );
});

test("the comparison is disabled, with a reason, without a PIA or with never-claim on", () => {
  fakeServer();
  const noPia: Scenario = { ...SAMPLE, taxpayer: { ...SAMPLE.taxpayer, social_security: null } };
  const { unmount } = render(wrap(<EarlyClaimPanel scenario={noPia} />));
  expect(screen.getByRole("button", { name: COMPARE })).toBeDisabled();
  expect(screen.getByTestId("early-claim-blocker")).toHaveTextContent(
    /Enter a Social Security PIA/,
  );
  unmount();
  render(wrap(<EarlyClaimPanel scenario={{ ...SAMPLE, never_claim_social_security: true }} />));
  expect(screen.getByRole("button", { name: COMPARE })).toBeDisabled();
  expect(screen.getByTestId("early-claim-blocker")).toHaveTextContent(
    /Never claim Social Security/,
  );
});

test("the comparison is enabled for a plan with a PIA", () => {
  fakeServer();
  render(wrap(<EarlyClaimPanel scenario={SAMPLE} />));
  expect(screen.getByRole("button", { name: COMPARE })).toBeEnabled();
  expect(screen.queryByTestId("early-claim-blocker")).toBeNull();
});
