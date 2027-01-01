import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";
import type { LocationProfile, Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import OverviewPage, { type OverviewPageProps } from "./OverviewPage";
import PlanSummary from "./PlanSummary";
import ScenarioForm from "./ScenarioForm";
import { MCCALL, RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, openTab, renderWithClient } from "./testServer";

function wrap(node: ReactNode) {
  return renderWithClient(node);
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

// The notes' accessible names (CostNotices LABEL).
const ESCROW = "Escrow property tax note";
const HOME_TAX = "Home property tax notice";
const OWNERSHIP = "Ownership costs after payoff note";

test("Housing tab: the escrow and ownership notes follow the inputs", () => {
  fakeServer();
  wrap(
    <Editable initial={WITH_HOME}>
      {(s, set) => <LocationPanel scenario={s} onChange={set} />}
    </Editable>,
  );
  // Ho2: the escrow's property tax is the bill, counted once. Ho1: no "not calculated" warning.
  expect(screen.getByRole("note", { name: ESCROW })).toHaveTextContent(
    "Property tax is counted once: your escrow’s property tax ($4,800 a year)",
  );
  expect(screen.queryByRole("note", { name: HOME_TAX })).toBeNull();
  // Ho3a: after payoff, tax and insurance stay as ownership costs.
  expect(screen.getByRole("note", { name: OWNERSHIP })).toHaveTextContent(
    "After the last mortgage payment in 2045, the property tax and insurance in the escrow are still charged, from 2046 on, as ownership costs.",
  );

  // Escrow property tax to 0: the planner's own calculation is used, so the escrow note goes.
  fireEvent.change(screen.getByLabelText("Yearly property tax in the escrow"), {
    target: { value: "0" },
  });
  expect(screen.queryByRole("note", { name: ESCROW })).toBeNull();
  expect(screen.queryByRole("note", { name: HOME_TAX })).toBeNull();
});

test("Housing tab: the escrow tax box is labelled, ordered and described as part of the escrow", () => {
  fakeServer();
  wrap(<LocationPanel scenario={WITH_HOME} onChange={() => {}} />);
  const tax = screen.getByLabelText("Yearly property tax in the escrow");
  expect(screen.getByLabelText("Yearly escrow total (tax + insurance)")).toBeTruthy();
  expect(screen.getByLabelText(/^Monthly payment/)).toBeTruthy();
  // The hint is visible, outside the label, and describes the box.
  expect(screen.getByText(/Part of the escrow total, not extra/)).toBeVisible();
  expect(tax).toHaveAccessibleDescription(/Part of the escrow total, not extra/);
  // DOM order of the first six boxes.
  const names = screen
    .getAllByRole("spinbutton")
    .map((el) => (el as HTMLInputElement).labels?.[0]?.firstChild?.textContent);
  const first = names.indexOf("Balance owed");
  expect(names.slice(first, first + 6)).toEqual([
    "Balance owed",
    "Annual rate (%)",
    "Monthly payment (P&I)",
    "Months left",
    "Yearly escrow total (tax + insurance)",
    "Yearly property tax in the escrow",
  ]);
  // Blank is an error, by the new name.
  fireEvent.change(tax, { target: { value: "" } });
  fireEvent.blur(tax);
  expect(screen.getByText("Yearly property tax in the escrow is required")).toBeTruthy();
});

test("Housing tab: a home at a location with no rate and no escrow tax warns", () => {
  fakeServer();
  const noRate: LocationProfile = { ...MCCALL, asset_taxes: { home_property_rate: null } };
  wrap(
    <LocationPanel
      scenario={{ ...PLAN, location: noRate, locations: [noRate], home: WITH_HOME.home }}
      onChange={() => {}}
    />,
  );
  const note = screen.getByRole("note", { name: HOME_TAX });
  expect(note).toHaveTextContent("⚠ Property tax on your home is not calculated");
});

test("Housing tab: no notices without a home or mortgage", () => {
  fakeServer();
  wrap(<LocationPanel scenario={PLAN} onChange={() => {}} />);
  for (const name of [ESCROW, HOME_TAX, OWNERSHIP])
    expect(screen.queryByRole("note", { name })).toBeNull();
});

// --- Locations: one open-ended entry, no overlaps -------------------------------------------

test("Locations: with no entry the plan location is the open-ended entry", () => {
  fakeServer();
  wrap(<LocationPanel scenario={PLAN} onChange={() => {}} />);
  // L-S3: "Now" is the row; the info note no longer renders on this tab (Review keeps it).
  expect(screen.getByRole("button", { name: /^Now: McCall, Idaho, 2026 onward/ })).toBeTruthy();
  expect(screen.queryByRole("note", { name: "Where you live note" })).toBeNull();
});

test("Locations: a saved same-year pair is flagged at its row; an edit cannot make one", () => {
  fakeServer();
  // Editing a move's year into another move's year is rejected at the field (L-S3).
  const two = {
    ...PLAN,
    location_timeline: [
      { location_id: MC.id, start_year: 2026 },
      { location_id: MC.id, start_year: 2031 },
    ],
  };
  const { unmount } = wrap(
    <Editable initial={two}>{(s, set) => <LocationPanel scenario={s} onChange={set} />}</Editable>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Move in 2031/ }));
  const year = screen.getByLabelText("Move 2 start year");
  fireEvent.change(year, { target: { value: "2026" } });
  fireEvent.blur(year);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: /^Move in 2031/ })).toBeTruthy();
  unmount();

  // A saved plan with the anomaly loads unchanged and says how to fix it, at the row.
  const saved = {
    ...two,
    location_timeline: [
      { location_id: MC.id, start_year: 2031 },
      { location_id: MC.id, start_year: 2031 },
    ],
  };
  wrap(<LocationPanel scenario={saved} onChange={() => {}} />);
  expect(screen.getAllByText("⚠ Two moves start in 2031. Fix: change one year.")).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

// --- Health tab ----------------------------------------------------------------------------

test("Health tab: the location line stands alone (its tax is counted, nothing to warn)", () => {
  fakeServer();
  wrap(<ScenarioForm scenario={PLAN} onChange={() => {}} />);
  openTab("Health care");
  expect(screen.getByText(/Location: McCall, Idaho/)).toBeTruthy();
  expect(screen.queryByRole("note", { name: /location timeline/i })).toBeNull();
});

// --- Plan summary --------------------------------------------------------------------------

test("Plan summary: the plan location shows as the first timeline row", () => {
  render(<PlanSummary scenario={WITH_HOME} onOpenInput={() => {}} />);
  const loc = screen.getByRole("region", { name: "Where you live summary" });
  expect(loc).toHaveTextContent("McCall, Idaho");
  expect(loc).toHaveTextContent("your plan's place (no move saved)");
  expect(loc).toHaveTextContent("onward");
  expect(within(loc).getByRole("note")).toHaveTextContent("counts as where you live from");
  const housing = screen.getByRole("region", { name: "Housing summary" });
  expect(housing).toHaveTextContent("Property tax is counted once");
  expect(housing).toHaveTextContent("After the last mortgage payment in 2045");
  expect(housing).not.toHaveTextContent("not calculated");
});

test("Plan summary: a timeline from the start year clears the location note", () => {
  render(
    <PlanSummary
      scenario={{ ...WITH_HOME, location_timeline: [{ location_id: MC.id, start_year: 2026 }] }}
      onOpenInput={() => {}}
    />,
  );
  const loc = screen.getByRole("region", { name: "Where you live summary" });
  expect(within(loc).queryByRole("note")).toBeNull();
  expect(loc).not.toHaveTextContent("no move saved");
});

test("Plan summary: no location and no timeline is federal only", () => {
  render(
    <PlanSummary scenario={{ ...PLAN, location: null, locations: [] }} onOpenInput={() => {}} />,
  );
  const loc = screen.getByRole("region", { name: "Where you live summary" });
  expect(loc).toHaveTextContent("No place to live chosen: US federal tax only.");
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

test("Overview: a location with no timeline is not a top issue any more", () => {
  overview({ scenario: PLAN });
  expect(screen.queryByText(/McCall, Idaho counts as where you live/)).toBeNull();
  expect(screen.queryByText(/not calculated without a location timeline/)).toBeNull();
});
