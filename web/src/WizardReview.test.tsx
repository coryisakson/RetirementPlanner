import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import Wizard from "./Wizard";
import { RESULT } from "./testFixtures";
import { fakeServer } from "./testServer";
import { DRAFT_KEY } from "./wizardDraft";

// Synthetic scenarios only.
beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

function setup() {
  const server = fakeServer();
  const onCreated = vi.fn();
  const onCancel = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Wizard onCancel={onCancel} onCreated={onCreated} />
    </QueryClientProvider>,
  );
  return { server, onCreated };
}

const posts = (server: ReturnType<typeof fakeServer>) =>
  server.fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === "/api/plans" && init?.method === "POST",
  );

/** I-S2: the birth date starts empty and Create waits for it. */
function typeBirthDate() {
  fireEvent.change(screen.getByLabelText(/^Birth date/), { target: { value: "1968-03-15" } });
}

async function toReview() {
  await screen.findByRole("heading", { name: "About you" });
  typeBirthDate();
  fireEvent.click(screen.getByRole("button", { name: "Skip to review" }));
  expect(screen.getByRole("heading", { name: "Review and create" })).toBeInTheDocument();
}

test("nothing is posted until Create plan, which posts the draft and opens the new plan", async () => {
  const { server, onCreated } = setup();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.change(screen.getByLabelText("Scenario name"), { target: { value: "Ours" } });
  typeBirthDate();
  fireEvent.click(screen.getByRole("button", { name: "Skip to review" }));
  expect(posts(server)).toHaveLength(0);
  // The read-only plan summary shows the draft.
  expect(screen.getByRole("region", { name: "Household summary" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(1));
  expect(posts(server)).toHaveLength(1);
  const saved = server.plans.get(1)!;
  expect(saved.detail.name).toBe("Ours");
  expect(saved.scenarios.get(1)).toMatchObject({ name: "Ours", accounts: [], spouse: null });
  // The draft is done: a reload does not bring it back.
  expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
});

test("unfinished items are warnings with a Go to step link, not blockers", async () => {
  const { onCreated } = setup();
  await toReview();
  const warnings = screen.getByRole("list", { name: "Unfinished items" });
  expect(within(warnings).getByText(/No accounts entered/)).toBeInTheDocument();
  fireEvent.click(within(warnings).getByRole("button", { name: "Go to step Accounts" }));
  expect(screen.getByRole("heading", { name: "Accounts" })).toHaveFocus();

  fireEvent.click(screen.getByRole("button", { name: "Skip to review" }));
  expect(screen.getByRole("button", { name: "Create plan" })).toBeEnabled();
  expect(onCreated).not.toHaveBeenCalled();
});

test("server validation paths are listed with links to the step that owns them", async () => {
  const { server, onCreated } = setup();
  const real = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/plans" && init?.method === "POST")
      return new Response(
        JSON.stringify({
          detail: [
            {
              loc: ["body", "scenario", "taxpayer", "birth_date"],
              msg: "Input should be a valid date",
            },
            { loc: ["body", "scenario", "spending", "annual"], msg: "Input should be a number" },
          ],
        }),
        { status: 422 },
      );
    return real(input, init);
  });
  await toReview();
  fireEvent.click(screen.getByRole("button", { name: "Create plan" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The server rejected the plan");
  expect(alert).toHaveTextContent("You › Birth date: Enter a date.");
  expect(alert).toHaveTextContent("Spending › Yearly spending: Enter a number.");
  expect(alert).not.toHaveTextContent(/taxpayer\.|Input should be/);
  expect(onCreated).not.toHaveBeenCalled();
  expect(window.sessionStorage.getItem(DRAFT_KEY)).not.toBeNull(); // the draft is kept

  fireEvent.click(within(alert).getByRole("button", { name: "Go to step About you" }));
  expect(screen.getByRole("heading", { name: "About you" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Skip to review" }));
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: "Go to step Spending" }),
  );
  expect(screen.getByRole("heading", { name: "Spending" })).toBeInTheDocument();
});

test("Projection so far is hidden until accounts exist, then follows the draft", async () => {
  const { server } = setup();
  server.run = () =>
    new Response(
      JSON.stringify({
        ...RESULT,
        summary: { ...RESULT.summary, shortfall_years: [], net_to_heirs: "395000" },
      }),
    );
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.queryByRole("region", { name: "Projection so far" })).not.toBeInTheDocument();

  typeBirthDate();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.change(screen.getByLabelText("Add account"), { target: { value: "cash" } });
  const strip = await screen.findByRole("region", { name: "Projection so far" }, { timeout: 3000 });
  await waitFor(() => expect(strip).toHaveTextContent("Funded through 2027"), { timeout: 3000 });
  expect(strip).toHaveTextContent("Net to heirs");
  expect(strip).toHaveTextContent("$395,000");
});
