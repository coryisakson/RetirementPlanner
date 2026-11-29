import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import YearTable from "./YearTable";
import { RESULT, SAMPLE } from "./testFixtures";
import type { Scenario } from "./api";

afterEach(() => vi.restoreAllMocks());

function mockApi(run: () => Response = () => new Response(JSON.stringify(RESULT))) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/api/projection/sample") return new Response(JSON.stringify(SAMPLE));
    if (url === "/api/projection/run") return run();
    return new Response("{}", { status: 404 });
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage />
    </QueryClientProvider>,
  );
}

test("form loads the sample and edits go into the run request", async () => {
  const fetchMock = mockApi();
  renderPage();
  const form = await screen.findByRole("form", { name: "Scenario" });
  expect(within(form).getByLabelText("Scenario name")).toHaveValue("Test couple");
  expect(within(form).getByLabelText("Filing status")).toHaveValue("mfj");
  expect(within(form).getAllByLabelText("Birth date")[0]).toHaveValue("1968-03-15");
  expect(within(form).getByLabelText("Inflation (%)")).toHaveValue(2.5);

  fireEvent.change(within(form).getByLabelText("Annual spending (today's $)"), {
    target: { value: "90000" },
  });
  fireEvent.change(within(form).getByLabelText("Stocks return (%)"), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Run projection" }));

  await screen.findByRole("table", { name: /Year-by-year projection/ });
  const call = fetchMock.mock.calls.find(([u]) => String(u) === "/api/projection/run");
  const sent = JSON.parse(String(call?.[1]?.body)) as Scenario;
  expect(sent.spending.annual).toBe("90000");
  expect(sent.assumptions.returns.stocks).toBe("0.07");
  expect(sent.accounts[0].account.id).toBe("brokerage");
});

test("results show summary, chart and the nominal/real toggle", async () => {
  mockApi();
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
  mockApi(
    () =>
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
      ),
  );
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Run projection" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "rmd.applicable_age_by_birth_date[3].applicable_age",
  );
});

test("validation errors show field paths", async () => {
  mockApi(
    () =>
      new Response(
        JSON.stringify({
          detail: [
            { loc: ["body", "taxpayer", "birth_date"], msg: "Input should be a valid date" },
          ],
        }),
        { status: 422 },
      ),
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
  mockApi();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  expect(screen.queryByRole("button", { name: "Remove Savings" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Add account"), { target: { value: "roth_ira" } });
  expect(screen.getByRole("group", { name: /Roth IRA 2/ })).toBeInTheDocument();
});
