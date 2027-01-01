import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import YearTable from "./YearTable";
import { RESULT, SAMPLE } from "./testFixtures";
import {
  expandStrategyBar,
  fakeServer,
  legacyLanding,
  openDrawer,
  openHistory,
  openTab,
  saveMenuButton,
  showHelp,
  type FakeServer,
  addAccount,
  confirmAdd,
  renderWithClient,
  callsTo,
} from "./testServer";
import type { Scenario } from "./api";

beforeEach(legacyLanding);

function renderPage(planId = 1) {
  return renderWithClient(<ProjectionPage planId={planId} />);
}

function setup(): FakeServer {
  const server = fakeServer();
  server.addPlan("Our plan");
  return server;
}

test("form loads the saved version and edits go into the run request", async () => {
  const server = setup();
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  expect(screen.getByRole("heading", { name: "Our plan" })).toBeInTheDocument();
  expect(within(form).getByLabelText("Scenario name")).toHaveValue("Test couple");
  expect(within(form).getByLabelText("Filing status")).toHaveValue("mfj");
  expect(within(form).getAllByLabelText("Birth date")[0]).toHaveValue("1968-03-15");
  expect(screen.getByLabelText("Inflation rate (%)")).toHaveValue(2.5);
  expect(screen.getByTestId("save-chip")).toHaveTextContent("All saved · version 1");

  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "90000" },
  });
  fireEvent.change(screen.getByLabelText("Stocks yearly return (%)"), { target: { value: "7" } });
  await waitFor(() => expect(callsTo(server, "/api/projection/run", "POST")).toHaveLength(1));

  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  // Unsaved edits run directly; nothing is saved by running.
  const [call] = callsTo(server, "/api/projection/run", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as Scenario;
  expect(sent.spending.annual).toBe("90000");
  expect(sent.assumptions.returns.stocks).toBe("0.07");
  expect(sent.accounts[0].account.id).toBe("brokerage");
});

test("an unchanged saved version runs through the plan endpoint", async () => {
  const server = setup();
  renderPage(); // the projection runs once when the editor opens (the inputs group is shown)
  await screen.findByRole("table", { name: /Year-by-year projection/, hidden: true });
  expect(callsTo(server, "/api/plans/1/versions/1/run", "POST")).toHaveLength(1);
  expect(callsTo(server, "/api/projection/run", "POST")).toHaveLength(0);
});

test("results show summary, chart and the nominal/real toggle", async () => {
  setup();
  renderPage();
  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  const table = await screen.findByRole("table", { name: /nominal dollars/ });
  expect(within(table).getAllByRole("row")).toHaveLength(3); // header + 2 years
  expect(screen.getByLabelText("Projection summary")).toHaveTextContent("1 (from 2027)");
  expect(screen.getByRole("figure", { name: /balances by account/ })).toBeInTheDocument();

  const row2027 = within(table).getByRole("rowheader", { name: "2027" }).closest("tr")!;
  expect(row2027).toHaveTextContent("$420,500");
  expect(row2027).toHaveTextContent("Shortfall $1,000");
  expect(row2027).toHaveTextContent("projected rule");

  await expandStrategyBar();

  fireEvent.click(screen.getByLabelText("Real (start-year $)"));
  const real = screen.getByRole("table", { name: /real/ });
  const realRow = within(real).getByRole("rowheader", { name: "2027" }).closest("tr")!;
  expect(realRow).toHaveTextContent("$410,244"); // 420,500 / 1.025
});

test("a blocked rule is reported by name", async () => {
  const server = setup();
  server.run = () =>
    new Response(
      JSON.stringify({
        detail: {
          message: "Run blocked",
          tax_year: 2026,
          blocked: [
            {
              path: "rmd.applicable_age_by_birth_date[3].applicable_age",
              needed_by: "rmd",
              todo: "TODO(verify)",
            },
          ],
        },
      }),
      { status: 409 },
    );
  renderPage();
  // Named in words, not as the rule path (UX I-S1).
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "This plan needs a tax rule value that is not verified yet (RMD rules › Applicable age by birth date › Applicable age)",
  );
  expect(alert).not.toHaveTextContent("rmd.applicable");
});

test("validation errors name the field as on screen", async () => {
  const server = setup();
  server.run = () =>
    new Response(
      JSON.stringify({
        detail: [{ loc: ["body", "taxpayer", "birth_date"], msg: "Input should be a valid date" }],
      }),
      { status: 422 },
    );
  renderPage();
  expect(await screen.findByRole("alert")).toHaveTextContent("You › Birth date: Enter a date.");
});

test("show the math expands the row's trace", () => {
  render(<YearTable rows={RESULT.rows} real={false} />);
  const button = screen.getByRole("button", { name: "Show math for 2026" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  const detail = document.getElementById("detail-2026")!;
  expect(detail).toHaveTextContent("gross_up");
  expect(detail).toHaveTextContent("Policy withdrawals raised to cover spending plus tax");
  expect(within(detail).getByLabelText("Rule values used")).toHaveTextContent("inflation = 0.025");
  expect(detail).toHaveTextContent("Basis (tax-free)"); // withdrawal by tax source
  fireEvent.click(screen.getByRole("button", { name: "Hide math for 2026" }));
  expect(document.getElementById("detail-2026")).toBeNull();
});

test("removing and adding accounts", async () => {
  setup();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Savings and accounts");
  openDrawer("Savings");
  fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
  expect(screen.queryByRole("button", { name: "Edit Savings" })).toBeNull();
  // New accounts are numbered per kind: the first Roth IRA is "Roth IRA 1".
  addAccount("roth_ira");
  expect(screen.getByRole("button", { name: "Edit Roth IRA 1" })).toBeInTheDocument();
});

test("several 401(k)s: add, edit employer, separation and Roth share, remove", async () => {
  const server = setup();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Savings and accounts");
  const add = () => addAccount("employer_plan");
  add();
  add(); // each Add goes through a draft
  openDrawer("401(k) 2");
  const second = screen.getByRole("group", { name: /^401\(k\) 2/ });
  // A new plan is at the current employer: separation blank.
  expect(within(second).getByLabelText(/Separation year/)).toHaveValue(null);
  expect(within(second).getByLabelText("Roth share of my contributions (%)")).toHaveValue(0);
  expect(
    within(showHelp(second, "Roth share of my contributions (%)")).getByText(
      /the rest goes in pre-tax/,
    ),
  ).toBeInTheDocument();
  expect(within(second).getByLabelText("Employee pre-tax")).toBeInTheDocument();
  expect(within(second).getByLabelText(/^Employer match \(already/)).toBeInTheDocument();
  expect(within(second).getByLabelText("Roth contributions")).toBeInTheDocument();

  fireEvent.change(within(second).getByLabelText("Employer name"), {
    target: { value: "Old Co" },
  });
  fireEvent.change(within(second).getByLabelText("Plan type"), { target: { value: "403b" } });
  fireEvent.change(within(second).getByLabelText(/Separation year/), {
    target: { value: "2020" },
  });
  fireEvent.change(within(second).getByLabelText("Roth share of my contributions (%)"), {
    target: { value: "30" },
  });
  openDrawer("401(k) 1");
  const first = screen.getByRole("group", { name: /^401\(k\) 1/ });
  fireEvent.change(within(first).getByLabelText("Roth share of my contributions (%)"), {
    target: { value: "100" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
  expect(screen.queryByRole("group", { name: /^401\(k\) 1/ })).toBeNull();
  add(); // numbering skips the name and id still in use
  expect(screen.getByRole("button", { name: "Edit 401(k) 3" })).toBeInTheDocument();

  await waitFor(() => expect(callsTo(server, "/api/projection/run", "POST")).toHaveLength(1));
  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  const [call] = callsTo(server, "/api/projection/run", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as Scenario;
  const plans = sent.accounts.filter((p) => p.account.kind === "employer_plan");
  expect(plans.map((p) => p.account.id)).toEqual(["employer-plan-2", "employer-plan-3"]);
  expect(plans[0].account).toMatchObject({
    name: "401(k) 2",
    employer: "Old Co",
    plan_type: "403b",
    separation_year: 2020,
    roth_percentage: "0.3",
  });
  expect(plans[0].current_employer).toBe(false);
  expect(plans[1].current_employer).toBe(true);
  expect(plans[1].asset_mix).toEqual({ stocks: "0.60", bonds: "0.40" });
});

test("typing the employer match splits it out of the pre-tax total, not added to it", async () => {
  const server = setup();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Savings and accounts");
  addAccount("employer_plan"); // "401(k) 1"; its balance is typed in the drawer below
  openDrawer("401(k) 1");
  const plan = screen.getByRole("group", { name: /^401\(k\) 1/ });
  // The deferrals first, then the match already sitting in the account.
  fireEvent.change(within(plan).getByLabelText("Employee pre-tax"), {
    target: { value: "620000" },
  });
  fireEvent.change(within(plan).getByLabelText(/^Employer match \(already/), {
    target: { value: "100000" },
  });
  // The match is part of the total, not extra: the total stays 620000 and the deferrals box
  // drops to the remainder. (The behaviour this replaces inflated the total to 720000.)
  await waitFor(() => expect(within(plan).getByLabelText("Employee pre-tax")).toHaveValue(520000));
  expect(plan.textContent).toContain("Total pre-tax: 620000");
  // The run request keeps pre_tax as the TOTAL and records the employer portion.
  await waitFor(() => expect(callsTo(server, "/api/projection/run", "POST")).toHaveLength(1));
  const [call] = callsTo(server, "/api/projection/run", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as Scenario;
  const k = sent.accounts.find((p) => p.account.kind === "employer_plan")!;
  expect(Number(k.account.pre_tax)).toBe(620000);
  expect(Number(k.account.employer_match)).toBe(100000);
});

test("asset mix sits in a collapsed advanced section and saved mixes are kept", async () => {
  const server = setup();
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  openTab("Savings and accounts");
  openDrawer("Joint brokerage");
  const brokerage = within(form).getByRole("group", { name: /Joint brokerage/ });
  const summary = within(brokerage).getByText("Advanced: asset mix");
  const details = summary.closest("details")!;
  expect(details).not.toHaveAttribute("open");
  expect(within(details).getByLabelText("Stocks (%), rest bonds")).toHaveValue(70);
  // Cash has no mix to set.
  openDrawer("Savings"); // the drawer follows the last Edit: Savings now
  const cash = within(form).getByRole("group", { name: /Savings/ });
  expect(within(cash).queryByText("Advanced: asset mix")).toBeNull();

  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "90000" },
  });
  await waitFor(() => expect(callsTo(server, "/api/projection/run", "POST")).toHaveLength(1));
  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  const [call] = callsTo(server, "/api/projection/run", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as Scenario;
  expect(sent.accounts).toEqual(SAMPLE.accounts);
});

test("cliff columns, near-cliff badges follow the margin, and the cliff chart", async () => {
  const server = setup();
  renderPage();
  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  const table = await screen.findByRole("table", { name: /nominal dollars/ });
  const row2026 = within(table).getByRole("rowheader", { name: "2026" }).closest("tr")!;
  const row2027 = within(table).getByRole("rowheader", { name: "2027" }).closest("tr")!;
  expect(row2026).toHaveTextContent("$12,833"); // ACA credit
  expect(row2026).toHaveTextContent("$2,600 to ACA cliff");
  expect(within(row2026).getByText("Near ACA cliff")).toBeInTheDocument();
  expect(row2027).toHaveTextContent("Over ACA cliff: lost $12,036");
  expect(screen.getByLabelText("Projection summary")).toHaveTextContent("$12,036");
  // The cliff chart and the margin are on the Taxes and cliffs tab.
  openTab("Taxes and cliffs");
  expect(screen.getByTestId("near-cliff-count")).toHaveTextContent("1 year within $5,000");
  expect(
    screen.getByRole("figure", { name: /Taxable income and MAGI against bracket and cliff/ }),
  ).toBeInTheDocument();

  // The margin is shown on Cliffs and edited on the Health tab only.
  expect(screen.getByTestId("near-cliff-margin")).toHaveTextContent("Warning margin: $5,000");
  expect(screen.queryByRole("spinbutton", { name: /Near-cliff warning margin/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "change on the Health tab" }));
  const field = await screen.findByLabelText(/Near-cliff warning margin/);
  expect(field.closest("[role=tabpanel]")).toHaveAttribute("id", "input-panel-health");
  // A $2,000 margin: 2026 is $2,600 under the cliff, no longer "near". The margin is an input
  // and goes to the server with the draft.
  fireEvent.change(field, { target: { value: "2000" } });
  openTab("Taxes and cliffs");
  expect(screen.getByTestId("near-cliff-count")).toHaveTextContent("0 years within $2,000");
  expect(screen.getByTestId("near-cliff-margin")).toHaveTextContent("Warning margin: $2,000");
  openTab("Year by year");
  const again = screen.getByRole("table", { name: /nominal dollars/ });
  const again2026 = within(again).getByRole("rowheader", { name: "2026" }).closest("tr")!;
  expect(within(again2026).queryByText("Near ACA cliff")).toBeNull();
  await waitFor(() => expect(callsTo(server, "/api/plans/1/draft", "PUT")).toHaveLength(1));
  const [draft] = callsTo(server, "/api/plans/1/draft", "PUT");
  const body = JSON.parse(String((draft[1] as RequestInit).body)) as { scenario: Scenario };
  expect(body.scenario.health?.near_cliff_margin).toBe("2000");
});

test("the math expander shows the cliff trace", () => {
  render(<YearTable rows={RESULT.rows} real={false} margin={5000} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2027" }));
  const detail = document.getElementById("detail-2027")!;
  expect(detail).toHaveTextContent("Cliff math");
  expect(detail).toHaveTextContent("Form 8962 line 7: applicable figure");
  expect(detail).toHaveTextContent("aca.upper_limit_fpl = 4.00");
  expect(detail).toHaveTextContent("line 5 401% FPL");
  expect(detail).toHaveTextContent("over by $5,400");
});

test("health coverage inputs go into the run request", async () => {
  const server = setup();
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  openTab("Health care");
  fireEvent.click(within(form).getByRole("button", { name: "Add coverage" }));
  const group = within(form).getByRole("group", { name: /^Coverage \S+ from 2026$/ });
  fireEvent.change(within(group).getByLabelText("To year (blank: end)"), {
    target: { value: "2027" },
  });
  fireEvent.change(within(group).getByLabelText("Benchmark SLCSP premium, yearly (today's $)"), {
    target: { value: "11000" },
  });
  confirmAdd("coverage");
  fireEvent.change(within(form).getByLabelText("IRMAA MAGI for 2024 (sets 2026 premiums)"), {
    target: { value: "150000" },
  });
  await expandStrategyBar();
  fireEvent.change(screen.getByLabelText("ACA 400% FPL subsidy cliff (law scenario)"), {
    target: { value: "off" },
  });
  await waitFor(() => expect(callsTo(server, "/api/projection/run", "POST")).toHaveLength(1));
  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  const [call] = callsTo(server, "/api/projection/run", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as Scenario;
  expect(sent.health?.coverage).toEqual([
    {
      person: "taxpayer",
      kind: "aca",
      start_year: 2026,
      end_year: 2027,
      slcsp_annual: "11000",
    },
  ]);
  expect(sent.health?.prior_magi).toEqual({ "2024": "150000" });
  expect(sent.law).toEqual({ aca_subsidy_cliff: false });
});

// --- persistence ----------------------------------------------------------------------------------

test("save creates a new version with the note and shows it in the history", async () => {
  const server = setup();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  const save = screen.getByRole("button", { name: "Save as version 2" });
  expect(save).toBeDisabled(); // nothing changed yet
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "91000" },
  });
  fireEvent.click(saveMenuButton("Add a note…"));
  fireEvent.change(screen.getByLabelText("Note for version 2"), { target: { value: "leaner" } });
  fireEvent.click(save);

  expect(await screen.findByText(/All saved · version 2/)).toBeInTheDocument();
  const [call] = callsTo(server, "/api/plans/1/versions", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as {
    scenario: Scenario;
    note: string;
  };
  expect(sent.note).toBe("leaner");
  expect(sent.scenario.spending.annual).toBe("91000");
  openHistory();
  const history = screen.getByRole("table", { name: "Versions" });
  const rows = within(history).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("v2");
  expect(rows[1]).toHaveTextContent("leaner");
  expect(rows[2]).toHaveTextContent("v1");
});

test("edits are autosaved to the server as a draft and reopened after a reload", async () => {
  const server = setup();
  const first = renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "77000" },
  });
  await waitFor(() => expect(callsTo(server, "/api/plans/1/draft", "PUT")).toHaveLength(1));
  expect(server.plans.get(1)!.detail.draft?.scenario.spending.annual).toBe("77000");
  expect(await screen.findByTestId("save-chip")).toHaveTextContent(
    "Changes kept — not yet a version",
  );

  first.unmount(); // "close the browser"
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(77000);
  // The save-state line says it; no separate "Reopened" banner (UX I-S5).
  expect(screen.getByTestId("save-chip")).toHaveTextContent("Changes kept — not yet a version");
  openHistory();
  expect(screen.getByRole("table", { name: "Versions" })).toHaveTextContent("v1");

  vi.spyOn(window, "confirm").mockReturnValue(true); // Discard asks first
  fireEvent.click(saveMenuButton("Discard changes since version 1…"));
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).toBeNull());
  await screen.findByRole("form", { name: "Scenario", hidden: true });
  expect(screen.getByLabelText("Yearly spending (today's $)", { selector: "input" })).toHaveValue(
    Number(SAMPLE.spending.annual),
  );
});

test("open an old version and restore it as the latest", async () => {
  const server = setup();
  server.saveVersion(1, { ...SAMPLE, name: "Second try" }, "v2 note");
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  expect(within(form).getByLabelText("Scenario name")).toHaveValue("Second try");

  openHistory();
  fireEvent.click(screen.getByRole("button", { name: "Open this version (1)" }));
  const old = await screen.findByRole("form", { name: "Scenario", hidden: true });
  await waitFor(() =>
    expect(within(old).getByLabelText("Scenario name")).toHaveValue("Test couple"),
  );
  expect(screen.getByTestId("save-chip")).toHaveTextContent("Viewing version 1 · latest is 2");

  fireEvent.click(screen.getByRole("button", { name: "Restore version 1" }));
  expect(await screen.findByText(/All saved · version 3/)).toBeInTheDocument();
  expect(server.plans.get(1)!.scenarios.get(3)!.name).toBe("Test couple");
  expect(screen.getByRole("table", { name: "Versions" })).toHaveTextContent(
    "Restored from version 1",
  );
});

test("compare two versions shows field changes and headline results side by side", async () => {
  const server = setup();
  server.saveVersion(1, { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "95000.00" } });
  const head = (tax: string, end: string, short: number | null) => ({
    headline: {
      lifetime_federal_tax: tax,
      lifetime_additional_tax: "0",
      lifetime_cliff_costs: "1200",
      lifetime_aca_cliff_loss: "1000",
      lifetime_irmaa_surcharge: "200",
      lifetime_aca_credit: "5000",
      near_cliff_years: 2,
      ending_balance: end,
      ending_balance_real: end,
      end_year: 2065,
      first_shortfall_year: short,
      shortfall_years: short ? 3 : 0,
    },
    error: null,
  });
  server.diff = {
    a: server.plans.get(1)!.detail.versions[0],
    b: server.plans.get(1)!.detail.versions[1],
    changes: [{ path: "spending.annual", kind: "changed", a: "105000.00", b: "95000.00" }],
    results: { a: head("612000", "1500000", 2060), b: head("598000", "2100000", null) },
  };
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  openHistory();
  expect(screen.getByLabelText("Version A")).toHaveValue("1");
  expect(screen.getByLabelText("Version B")).toHaveValue("2");
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));

  const changes = await screen.findByRole("table", { name: "Input changes" });
  const row = within(changes).getByRole("rowheader", { name: "spending.annual" }).closest("tr")!;
  expect(row).toHaveTextContent("105000.00");
  expect(row).toHaveTextContent("95000.00");
  const heads = screen.getByRole("table", { name: "Headline results" });
  const tax = within(heads).getByRole("rowheader", { name: "Lifetime federal tax" }).closest("tr")!;
  expect(tax).toHaveTextContent("$612,000");
  expect(tax).toHaveTextContent("$598,000");
  const shortfall = within(heads)
    .getByRole("rowheader", { name: "First shortfall year" })
    .closest("tr")!;
  expect(shortfall).toHaveTextContent("2060 (3 years)");
  expect(shortfall).toHaveTextContent("None");
  const cliffRow = within(heads)
    .getByRole("rowheader", { name: "Lifetime income-cliff effect" })
    .closest("tr")!;
  expect(cliffRow).toHaveTextContent("$1,200 (lost subsidy $1,000, Medicare surcharge $200)");
  expect(callsTo(server, "/api/plans/1/diff?a=1&b=2&results=true")).toHaveLength(1);
});

test("with an ACA cap the Taxes and cliffs tab and year detail say where MAGI stands in plain English", async () => {
  const server = setup();
  const cap = (over: boolean) => ({
    cliff: "aca_target" as const,
    label: "ACA cap: 250% FPL less $5,000 buffer",
    magi: "55000",
    threshold: "60000",
    headroom: over ? null : "4000",
    over_by: over ? "3000" : null,
    near: false,
    applies_to_year: 2026,
    target_fpl_pct: 250,
  });
  const forced = {
    step: "cap_fill",
    description: "ACA cap fill",
    rules: {},
    lines: { over_cap_before_draws: "1" },
  };
  server.run = () =>
    new Response(
      JSON.stringify({
        ...RESULT,
        summary: { ...RESULT.summary, over_aca_target_years: [2027] },
        rows: RESULT.rows.map((r) => ({
          ...r,
          cliffs: { ...r.cliffs, headroom: [...r.cliffs.headroom, cap(r.year === 2027)] },
          trace: r.year === 2027 ? [...r.trace, forced] : r.trace,
        })),
      }),
    );
  renderPage();
  await screen.findByRole("tab", { name: "Year by year" });
  openTab("Year by year");
  const table = await screen.findByRole("table", { name: /nominal dollars/ });
  const row2027 = within(table).getByRole("rowheader", { name: "2027" }).closest("tr")!;
  expect(within(row2027).getByText("Over ACA cap")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  expect(document.getElementById("detail-2026")).toHaveTextContent(
    "$4,000 of MAGI room left under your 250% cap",
  );
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2027" }));
  expect(document.getElementById("detail-2027")).toHaveTextContent(
    "$3,000 over your 250% cap: RMDs, wages and benefits alone exceed the cap, so it is unavoidable",
  );
  openTab("Taxes and cliffs");
  expect(screen.getByTestId("cap-years")).toHaveTextContent("over your ACA cap in 2027");
});

test("the header says cached when the server answered the run from its cache", async () => {
  const server = setup();
  server.run = () =>
    new Response(JSON.stringify(RESULT), { status: 200, headers: { "X-Cache": "hit" } });
  renderPage();
  await screen.findByRole("table", { name: /Year-by-year projection/, hidden: true });
  const banner = screen.getByRole("region", { name: "Plan overview" });
  await waitFor(() => expect(banner).toHaveTextContent("Updated · cached"));
});

test("the header shows plain Updated when the run was computed", async () => {
  setup();
  renderPage();
  await screen.findByRole("table", { name: /Year-by-year projection/, hidden: true });
  const banner = screen.getByRole("region", { name: "Plan overview" });
  expect(banner).toHaveTextContent("Updated");
  expect(banner).not.toHaveTextContent("cached");
});
