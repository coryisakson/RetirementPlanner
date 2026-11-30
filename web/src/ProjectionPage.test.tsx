import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import YearTable from "./YearTable";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, type FakeServer } from "./testServer";
import type { Scenario } from "./api";

afterEach(() => vi.restoreAllMocks());

function renderPage(planId = 1) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={planId} />
    </QueryClientProvider>,
  );
}

function setup(): FakeServer {
  const server = fakeServer();
  server.addPlan("Our plan");
  return server;
}

function calls(server: FakeServer, url: string, method = "GET") {
  return server.fetchMock.mock.calls.filter(
    ([u, init]) =>
      String(u) === url && ((init as RequestInit | undefined)?.method ?? "GET") === method,
  );
}

test("form loads the saved version and edits go into the run request", async () => {
  const server = setup();
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  expect(screen.getByRole("heading", { name: "Our plan" })).toBeInTheDocument();
  expect(within(form).getByLabelText("Scenario name")).toHaveValue("Test couple");
  expect(within(form).getByLabelText("Filing status")).toHaveValue("mfj");
  expect(within(form).getAllByLabelText("Birth date")[0]).toHaveValue("1968-03-15");
  expect(within(form).getByLabelText("Inflation (%)")).toHaveValue(2.5);
  expect(screen.getByRole("status")).toHaveTextContent("Saved as version 1.");

  fireEvent.change(within(form).getByLabelText("Annual spending (today's $)"), {
    target: { value: "90000" },
  });
  fireEvent.change(within(form).getByLabelText("Stocks return (%)"), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Run projection" }));

  await screen.findByRole("table", { name: /Year-by-year projection/ });
  // Unsaved edits run directly; nothing is saved by running.
  const [call] = calls(server, "/api/projection/run", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as Scenario;
  expect(sent.spending.annual).toBe("90000");
  expect(sent.assumptions.returns.stocks).toBe("0.07");
  expect(sent.accounts[0].account.id).toBe("brokerage");
});

test("an unchanged saved version runs through the plan endpoint", async () => {
  const server = setup();
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Run projection" }));
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  expect(calls(server, "/api/plans/1/versions/1/run", "POST")).toHaveLength(1);
  expect(calls(server, "/api/projection/run", "POST")).toHaveLength(0);
});

test("results show summary, chart and the nominal/real toggle", async () => {
  setup();
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Run projection" }));
  const table = await screen.findByRole("table", { name: /nominal dollars/ });
  expect(within(table).getAllByRole("row")).toHaveLength(3); // header + 2 years
  expect(screen.getByLabelText("Projection summary")).toHaveTextContent("1 (from 2027)");
  expect(screen.getByRole("figure", { name: /balances by account/ })).toBeInTheDocument();

  const row2027 = within(table).getByRole("rowheader", { name: "2027" }).closest("tr")!;
  expect(row2027).toHaveTextContent("$420,500");
  expect(row2027).toHaveTextContent("Shortfall $1,000");
  expect(row2027).toHaveTextContent("projected rule");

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
  fireEvent.click(await screen.findByRole("button", { name: "Run projection" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "rmd.applicable_age_by_birth_date[3].applicable_age",
  );
});

test("validation errors show field paths", async () => {
  const server = setup();
  server.run = () =>
    new Response(
      JSON.stringify({
        detail: [{ loc: ["body", "taxpayer", "birth_date"], msg: "Input should be a valid date" }],
      }),
      { status: 422 },
    );
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Run projection" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "taxpayer.birth_date: Input should be a valid date",
  );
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
  expect(detail).toHaveTextContent("basis"); // withdrawal by tax source
  fireEvent.click(screen.getByRole("button", { name: "Hide math for 2026" }));
  expect(document.getElementById("detail-2026")).toBeNull();
});

test("removing and adding accounts", async () => {
  setup();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  expect(screen.queryByRole("button", { name: "Remove Savings" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Add account"), { target: { value: "roth_ira" } });
  expect(screen.getByRole("group", { name: /Roth IRA 2/ })).toBeInTheDocument();
});

// --- persistence ----------------------------------------------------------------------------------

test("save creates a new version with the note and shows it in the history", async () => {
  const server = setup();
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  const save = screen.getByRole("button", { name: "Save version" });
  expect(save).toBeDisabled(); // nothing changed yet
  fireEvent.change(within(form).getByLabelText("Annual spending (today's $)"), {
    target: { value: "91000" },
  });
  fireEvent.change(screen.getByLabelText("Version note"), { target: { value: "leaner" } });
  fireEvent.click(save);

  expect(await screen.findByText("Saved as version 2.")).toBeInTheDocument();
  const [call] = calls(server, "/api/plans/1/versions", "POST");
  const sent = JSON.parse(String((call[1] as RequestInit).body)) as {
    scenario: Scenario;
    note: string;
  };
  expect(sent.note).toBe("leaner");
  expect(sent.scenario.spending.annual).toBe("91000");
  const history = screen.getByRole("table", { name: "Versions" });
  const rows = within(history).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("v2");
  expect(rows[1]).toHaveTextContent("leaner");
  expect(rows[2]).toHaveTextContent("v1");
});

test("edits are autosaved to the server as a draft and reopened after a reload", async () => {
  const server = setup();
  const first = renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(within(form).getByLabelText("Annual spending (today's $)"), {
    target: { value: "77000" },
  });
  await waitFor(() => expect(calls(server, "/api/plans/1/draft", "PUT")).toHaveLength(1));
  expect(server.plans.get(1)!.detail.draft?.scenario.spending.annual).toBe("77000");
  expect(await screen.findByRole("status")).toHaveTextContent("draft kept on the server");

  first.unmount(); // "close the browser"
  renderPage();
  const again = await screen.findByRole("form", { name: "Scenario" });
  expect(within(again).getByLabelText("Annual spending (today's $)")).toHaveValue(77000);
  expect(screen.getByText(/Reopened your unsaved edits/)).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Versions" })).toHaveTextContent("v1");

  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).toBeNull());
  expect(
    within(await screen.findByRole("form", { name: "Scenario" })).getByLabelText(
      "Annual spending (today's $)",
    ),
  ).toHaveValue(Number(SAMPLE.spending.annual));
});

test("open an old version and restore it as the latest", async () => {
  const server = setup();
  server.saveVersion(1, { ...SAMPLE, name: "Second try" }, "v2 note");
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  expect(within(form).getByLabelText("Scenario name")).toHaveValue("Second try");

  fireEvent.click(screen.getByRole("button", { name: "Open version 1" }));
  const old = await screen.findByRole("form", { name: "Scenario" });
  await waitFor(() =>
    expect(within(old).getByLabelText("Scenario name")).toHaveValue("Test couple"),
  );
  expect(screen.getByRole("status")).toHaveTextContent("Viewing version 1 (latest is 2)");

  fireEvent.click(screen.getByRole("button", { name: "Restore version 1" }));
  expect(await screen.findByText("Saved as version 3.")).toBeInTheDocument();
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
  expect(calls(server, "/api/plans/1/diff?a=1&b=2&results=true")).toHaveLength(1);
});
