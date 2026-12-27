import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { LocationProfile, Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import OverviewPage, { type OverviewPageProps } from "./OverviewPage";
import PlanSummary from "./PlanSummary";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, openTab } from "./testServer";

afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const RATE = { value: "0.0047", source: "official-source-rate", verified: "2026-11-30" };
const MC: LocationProfile = { ...MCCALL, asset_taxes: { home_property_rate: RATE } };
const MORTGAGE = {
  balance: "30000.00",
  annual_rate: "0.06",
  monthly_payment: "1330.00",
  remaining_months: 24,
  escrow_annual: "7200.00",
  escrow_property_tax: "4800.00",
  policy: "keep" as const,
};

// The unchanged sample shape: a location, an empty timeline, no domicile (major-costs.md §4.3).
const PLAN: Scenario = {
  ...SAMPLE,
  end_year: 2065,
  location: MC,
  locations: [MC],
  location_timeline: [],
  domicile_state_id: null,
};
const WITH_HOME: Scenario = {
  ...PLAN,
  home: { value: "500000.00", location_id: MC.id },
  mortgage: { ...MORTGAGE, remaining_months: 240 },
};

function Editable({
  initial,
  children,
}: {
  initial: Scenario;
  children: (s: Scenario, set: (s: Scenario) => void) => ReactNode;
}) {
  const [s, setS] = useState(initial);
  return <>{children(s, setS)}</>;
}

// --- Housing tab ----------------------------------------------------------------------------

test("Housing tab: home-tax, double-count and post-payoff notices appear and disappear with the inputs", () => {
  fakeServer();
  wrap(
    <Editable initial={WITH_HOME}>
      {(s, set) => <LocationPanel scenario={s} onChange={set} />}
    </Editable>,
  );
  expect(screen.getByText(/Property tax is not calculated in these years: 2026–2065/)).toBeTruthy();
  // No calculated tax without a timeline, so no double count yet.
  expect(screen.queryByText(/both are charged/)).toBeNull();
  expect(screen.getByText(/last payment is in 2045/)).toBeTruthy();

  // Put the household at the home from the start: the home notice goes, the double count arrives.
  fireEvent.click(screen.getByRole("button", { name: "Add segment" }));
  expect(screen.queryByText(/Property tax is not calculated in these years/)).toBeNull();
  expect(screen.getByText(/both are charged/)).toBeTruthy();

  // Escrow property tax to 0: the double count goes.
  fireEvent.change(screen.getByLabelText(/of which property tax/), { target: { value: "0" } });
  expect(screen.queryByText(/both are charged/)).toBeNull();
});

test("Housing tab: no notices without a home or mortgage", () => {
  fakeServer();
  wrap(<LocationPanel scenario={PLAN} onChange={() => {}} />);
  expect(screen.queryByText(/Property tax is not calculated/)).toBeNull();
  expect(screen.queryByText(/both are charged/)).toBeNull();
  expect(screen.queryByText(/last payment is in/)).toBeNull();
});

// --- Health tab ----------------------------------------------------------------------------

test("Health tab shows the location notice next to the location line", () => {
  fakeServer();
  wrap(<ScenarioForm scenario={PLAN} onChange={() => {}} />);
  openTab("Health and cliffs");
  expect(screen.getByText(/Location: McCall, Idaho/)).toBeTruthy();
  const note = screen.getByRole("note", { name: /location timeline/i });
  expect(note).toHaveTextContent("not calculated");
});

test("Health tab: no notice once the timeline covers the location", () => {
  fakeServer();
  wrap(
    <ScenarioForm
      scenario={{ ...PLAN, location_timeline: [{ location_id: MC.id, start_year: 2026 }] }}
      onChange={() => {}}
    />,
  );
  openTab("Health and cliffs");
  expect(screen.queryByRole("note", { name: /location timeline/i })).toBeNull();
});

// --- Plan summary --------------------------------------------------------------------------

test("Plan summary: Locations section carries the location notice, Housing the home-tax notice", () => {
  render(<PlanSummary scenario={WITH_HOME} onOpenInput={() => {}} />);
  const loc = screen.getByRole("region", { name: "Locations and timeline summary" });
  expect(within(loc).getByRole("note")).toHaveTextContent("not calculated");
  const housing = screen.getByRole("region", { name: "Housing summary" });
  expect(housing).toHaveTextContent("Property tax is not calculated in these years: 2026–2065");
  expect(housing).toHaveTextContent("last payment is in 2045");
});

test("Plan summary: a timeline at the home clears both notices", () => {
  render(
    <PlanSummary
      scenario={{ ...WITH_HOME, location_timeline: [{ location_id: MC.id, start_year: 2026 }] }}
      onOpenInput={() => {}}
    />,
  );
  const loc = screen.getByRole("region", { name: "Locations and timeline summary" });
  expect(within(loc).queryByRole("note")).toBeNull();
  expect(screen.getByRole("region", { name: "Housing summary" })).not.toHaveTextContent(
    "Property tax is not calculated",
  );
});

// --- Overview ------------------------------------------------------------------------------

function overview(over: Partial<OverviewPageProps> = {}) {
  const props: OverviewPageProps = {
    result: RESULT,
    planName: "Synthetic plan",
    real: false,
    onReal: () => {},
    running: false,
    error: null,
    onRun: () => {},
    accounts: SAMPLE.accounts,
    owners: { taxpayer: "Pat", spouse: "Sam" },
    issueCount: 0,
    onOpenIssues: () => {},
    onOpenTab: () => {},
    onOpenInput: () => {},
    ...over,
  };
  return wrap(<OverviewPage {...props} />);
}

test("Overview: the location notice is in Top issues and opens the Locations inputs", () => {
  const open = vi.fn();
  overview({ scenario: PLAN, onOpenInput: open });
  const list = screen.getByRole("list", { name: "Top issues" });
  expect(list).toHaveTextContent("McCall, Idaho");
  expect(list).toHaveTextContent("not calculated");
  fireEvent.click(within(list).getAllByRole("button", { name: "Open" }).at(-1)!);
  expect(open).toHaveBeenCalledWith("locations");
});

test("Overview: no location notice when a timeline exists", () => {
  overview({
    scenario: { ...PLAN, location_timeline: [{ location_id: MC.id, start_year: 2026 }] },
  });
  expect(screen.queryByText(/not calculated without a location timeline/)).toBeNull();
});
