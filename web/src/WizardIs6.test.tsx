// UX input-screens slice I-S6: wizard rework. Server-side draft and the home "Finish your new
// plan" card (owner decision D2), the Back / Continue frame, real ✓ and – step states, the
// simplified steps, market presets (D4: no agreed source, so only "Middle" and "My own numbers")
// and Create plan at the top of Review.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import PlansPage from "./PlansPage";
import Wizard from "./Wizard";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";
import css from "./styles.css?raw";
import { DRAFT_KEY, blankDraft } from "./wizardDraft";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderWizard(onCancel = vi.fn(), onCreated = vi.fn()) {
  const view = render(
    <QueryClientProvider client={client()}>
      <Wizard onCancel={onCancel} onCreated={onCreated} />
    </QueryClientProvider>,
  );
  return { onCancel, onCreated, view };
}

const steps = () => within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
const wizardPuts = (server: ReturnType<typeof fakeServer>) =>
  server.fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === "/api/wizard-draft" && init?.method === "PUT",
  );

test("three-button frame: Continue, Back from step 2 on, then Save and finish later · Cancel", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Skip/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  expect(screen.getByRole("button", { name: "Save and finish later" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  expect(screen.getByText("Step 1 of 6 · About you")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("heading", { name: "Your savings" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
  expect(screen.getByText("Step 2 of 6 · Your savings")).toBeInTheDocument();
  // The intro sentence is on step 1 only.
  expect(screen.queryByText(/about 5 minutes/i)).toBeNull();
});

test("done steps get ✓ and skipped ones get –, not a ✓ for an empty step", async () => {
  fakeServer();
  renderWizard();
  fireEvent.change(await screen.findByLabelText(/^Date of birth/), {
    target: { value: "1968-03-15" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" })); // About you: filled
  fireEvent.click(screen.getByRole("button", { name: "Continue" })); // Savings: nothing added
  const li = steps();
  expect(li[0]).toHaveClass("done");
  expect(li[0]).toHaveTextContent("(done)");
  expect(li[1]).toHaveClass("skipped");
  expect(li[1]).toHaveTextContent("(skipped)");
  expect(li[1]).not.toHaveClass("done");
  expect(li[2]).toHaveAttribute("aria-current", "step");
  expect(li[3]).not.toHaveClass("done");
  expect(li[3]).not.toHaveClass("skipped");

  const rule = (sel: string) =>
    new RegExp(`(?:^|\\n)${sel.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  expect(rule(".wizard-steps li.done::before")).toMatch(/content: "\\2713/);
  expect(rule(".wizard-steps li.skipped::before")).toMatch(/content: "\\2013/);
});

test("the column is centred and capped at 640px", () => {
  const block = /(?:^|\n)\.wizard \{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(block).toMatch(/max-width: 640px/);
  expect(block).toMatch(/margin: 0 auto/);
});

test("the draft is written to the server after step 1, not before, and resumes from it", async () => {
  const server = fakeServer();
  const first = renderWizard();
  fireEvent.change(await screen.findByLabelText("Your first name"), {
    target: { value: "Robin" },
  });
  await new Promise((r) => setTimeout(r, 50));
  expect(wizardPuts(server)).toHaveLength(0); // still on step 1
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft?.step).toBe(1));
  expect(server.wizardDraft?.scenario.taxpayer.name).toBe("Robin");
  first.view.unmount();

  // A closed tab: nothing in this browser, the server still has it.
  window.sessionStorage.clear();
  renderWizard();
  expect(await screen.findByRole("heading", { name: "Your savings" })).toBeInTheDocument();
  expect(screen.getByText(/continuing your unfinished plan/i)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByLabelText("Your first name")).toHaveValue("Robin");
});

test("a reopened old tab cannot overwrite newer progress saved on the server", async () => {
  const server = fakeServer();
  const first = renderWizard();
  fireEvent.change(await screen.findByLabelText("Your first name"), {
    target: { value: "Robin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft?.step).toBe(1));
  first.view.unmount();

  // Meanwhile another tab took the same draft further.
  const newer = {
    ...server.wizardDraft!.scenario,
    taxpayer: { ...server.wizardDraft!.scenario.taxpayer, name: "Newer tab" },
  };
  server.wizardDraft = {
    scenario: newer,
    step: 4,
    created_at: server.wizardDraft!.created_at,
    updated_at: "2026-12-29T13:00:00Z",
  };

  // This tab is reopened from its own stored copy and edited.
  renderWizard();
  await screen.findByRole("heading", { name: "Your savings" });
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.change(await screen.findByLabelText("Your first name"), {
    target: { value: "Old tab" },
  });
  expect(await screen.findByText(/changed in another tab/i)).toBeInTheDocument();
  expect(server.wizardDraft?.step).toBe(4);
  expect(server.wizardDraft?.scenario.taxpayer.name).toBe("Newer tab");

  // The newer copy can be taken, and then this tab follows it.
  fireEvent.click(screen.getByRole("button", { name: "Use the saved copy" }));
  expect(await screen.findByText("Step 5 of 6 · Markets")).toBeInTheDocument();
  expect(screen.queryByText(/changed in another tab/i)).toBeNull();
  expect(server.wizardDraft?.scenario.taxpayer.name).toBe("Newer tab");
});

test("typing while a draft write is still on its way is not taken for another tab", async () => {
  const server = fakeServer();
  const real = server.fetchMock.getMockImplementation()!;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  server.fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/wizard-draft" && init?.method === "PUT" && !held) {
      held = true;
      await gate;
    }
    return real(input, init);
  });
  renderWizard();
  fireEvent.change(await screen.findByLabelText("Your first name"), {
    target: { value: "Robin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(wizardPuts(server)).toHaveLength(1));
  // The first write is slow; a later edit must wait for it and name the stamp it gets back.
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.change(await screen.findByLabelText("Your first name"), {
    target: { value: "Robin Lee" },
  });
  await new Promise((r) => setTimeout(r, 400));
  release();
  await waitFor(() => expect(server.wizardDraft?.scenario.taxpayer.name).toBe("Robin Lee"));
  expect(screen.queryByText(/changed in another tab/i)).toBeNull();
});

test("Save and finish later writes the draft now and returns home", async () => {
  const server = fakeServer();
  const { onCancel } = renderWizard();
  fireEvent.change(await screen.findByLabelText("Your first name"), {
    target: { value: "Robin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save and finish later" }));
  await waitFor(() => expect(onCancel).toHaveBeenCalled());
  expect(server.wizardDraft?.scenario.taxpayer.name).toBe("Robin");
  expect(server.wizardDraft?.step).toBe(0);
});

test("Cancel asks to delete the unfinished plan; No keeps it, Yes deletes it", async () => {
  const server = fakeServer();
  const { onCancel } = renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft).not.toBeNull());

  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(ask).toHaveBeenCalledWith("Delete this unfinished plan?");
  expect(onCancel).not.toHaveBeenCalled();
  expect(server.wizardDraft).not.toBeNull();

  ask.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(onCancel).toHaveBeenCalled());
  expect(server.wizardDraft).toBeNull();
  expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
});

test("Cancel on an untouched wizard leaves without asking", async () => {
  fakeServer();
  const ask = vi.spyOn(window, "confirm");
  const { onCancel } = renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(ask).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalled();
});

test("Create plan deletes the server draft", async () => {
  const server = fakeServer();
  const draft = { ...blankDraft(SAMPLE), taxpayer: { ...blankDraft(SAMPLE).taxpayer } };
  draft.taxpayer.birth_date = "1968-03-15";
  server.wizardDraft = {
    scenario: draft,
    step: 5,
    created_at: "2026-12-29T10:00:00Z",
    updated_at: "2026-12-29T10:00:00Z",
  };
  const { onCreated } = renderWizard();
  await screen.findByRole("heading", { name: "Review and create" });
  fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalled());
  expect(server.wizardDraft).toBeNull();
});

test("step 1: who is in the plan decides the filing status; Head of household is in More options", async () => {
  const server = fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.queryByLabelText("Filing status")).toBeNull();
  expect(screen.getByRole("radio", { name: "Just me" })).toBeChecked();
  expect(screen.getByText(/most plans use 90–95/i)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("radio", { name: "Me and my spouse/partner" }));
  expect(screen.getByLabelText("Your spouse's first name")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft?.scenario.filing_status).toBe("mfj"));
  expect(server.wizardDraft?.scenario.spouse).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  fireEvent.click(screen.getByRole("radio", { name: "Just me" }));
  const more = screen.getByText(/^More options/).closest("details")!;
  fireEvent.click(within(more).getByLabelText("File as head of household"));
  expect(within(more).getByLabelText("Plan name")).toHaveValue("My plan");
  expect(within(more).getByLabelText("First plan year")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft?.scenario.filing_status).toBe("hoh"));
  expect(server.wizardDraft?.scenario.spouse).toBeNull();
});

test("step 1: Already retired clears the stop date and wages", async () => {
  const server = fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
  fireEvent.change(screen.getByLabelText(/^I plan to stop on/), {
    target: { value: "2030-07-01" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  // Step 3 shows the stop date read-only with a way back to change it.
  expect(screen.getByText(/Wages stop 07\/2030/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Change your stop date" }));
  fireEvent.click(screen.getByRole("radio", { name: "No, already retired" }));
  expect(screen.queryByLabelText(/^I plan to stop on/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft?.scenario.taxpayer.retirement_date).toBeNull());
  expect(server.wizardDraft?.scenario.taxpayer.wages).toBe("0.00");
});

test("step 3 leaves out the Social Security strategy switches", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(
    within(screen.getByRole("list", { name: "Steps" })).getByRole("button", {
      name: "Income and Social Security",
    }),
  );
  expect(screen.getByRole("heading", { name: "Income and Social Security" })).toBeInTheDocument();
  expect(screen.queryByText(/never claim/i)).toBeNull();
  expect(screen.queryByText(/claim as early as possible/i)).toBeNull();
});

test("step 2 says which statement to use and keeps a running total", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  const year = SAMPLE.start_year - 1;
  expect(screen.getByText(`Use your most recent statement (Dec 31, ${year}).`)).toBeInTheDocument();
  expect(screen.getByText("Total so far: $0")).toBeInTheDocument();
});

test("step 4 leaves out the working-years floor and the Budget and Market pointer", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(
    within(screen.getByRole("list", { name: "Steps" })).getByRole("button", {
      name: "Your spending",
    }),
  );
  expect(screen.getByTestId("spending-note")).toBeInTheDocument();
  expect(screen.queryByTestId("spending-floor-note")).toBeNull();
  expect(screen.queryByText(/strategy is on the Spending tab/)).toBeNull();
});

test("step 5: Middle of the road by default; My own numbers opens the boxes, no real estate", async () => {
  const server = fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(
    within(screen.getByRole("list", { name: "Steps" })).getByRole("button", {
      name: "Markets",
    }),
  );
  const middle = screen.getByRole("radio", { name: /^Middle of the road/ });
  expect(middle).toBeChecked();
  expect(screen.getAllByRole("radio")).toHaveLength(2); // D4: no Cautious/Hopeful without a source
  expect(screen.getByText(/returns are before inflation/i)).toBeInTheDocument();
  expect(screen.queryByLabelText(/^Stocks return/)).toBeNull();

  fireEvent.click(screen.getByRole("radio", { name: "My own numbers" }));
  const stocks = screen.getByLabelText(/^Stocks return/);
  expect(screen.queryByLabelText(/^Real estate return/)).toBeNull();
  fireEvent.change(stocks, { target: { value: "7" } });
  fireEvent.blur(stocks);

  // Middle puts today's defaults back.
  fireEvent.click(middle);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(server.wizardDraft?.step).toBe(5));
  expect(server.wizardDraft?.scenario.assumptions).toEqual(SAMPLE.assumptions);
});

test("review: Create plan comes first, a checklist names each step, details are folded", async () => {
  fakeServer();
  window.sessionStorage.setItem(
    DRAFT_KEY,
    JSON.stringify({
      ...blankDraft(SAMPLE),
      taxpayer: { ...blankDraft(SAMPLE).taxpayer, name: "Robin", birth_date: "1968-03-15" },
    }),
  );
  window.sessionStorage.setItem("rp.wizard.step", "5");
  renderWizard();
  const create = await screen.findByRole("button", { name: "Create plan" });
  const details = screen.getByText(/^Full details/).closest("details")!;
  expect(details).not.toHaveAttribute("open");
  // Create plan sits before the summary in the page.
  expect(create.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const list = screen.getByRole("list", { name: "Ready to create" });
  expect(within(list).getByText(/^You: Robin/)).toBeInTheDocument();
  expect(within(list).getByText(/Savings: no accounts entered/)).toBeInTheDocument();
  expect(within(list).getByText(/Markets: middle of the road/)).toBeInTheDocument();
  // "Go to step" names its step.
  expect(screen.getAllByRole("button", { name: "Go to Your savings" }).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Print" })).toBeNull();
});

test("the projection strip says what is left at the end, not 'Net to heirs'", async () => {
  fakeServer();
  window.sessionStorage.setItem(
    DRAFT_KEY,
    JSON.stringify({ ...SAMPLE, spouse: null, filing_status: "single" }),
  );
  renderWizard();
  const strip = await screen.findByRole("region", { name: "Projection so far" }, { timeout: 3000 });
  expect(strip).toHaveTextContent(/Left at the end/);
  expect(strip).not.toHaveTextContent(/heirs/i);
});

// --- home ------------------------------------------------------------------------------------

function renderHome() {
  return render(
    <QueryClientProvider client={client()}>
      <PlansPage onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
}

test("home shows an unfinished wizard plan as Finish your new plan, with its step", async () => {
  const server = fakeServer();
  server.addPlan("Ours");
  server.wizardDraft = {
    scenario: { ...blankDraft(SAMPLE), name: "Robin's plan" },
    step: 2,
    created_at: "2026-12-29T10:00:00Z",
    updated_at: "2026-12-29T10:00:00Z",
  };
  renderHome();
  const card = await screen.findByRole("region", { name: "Finish your new plan" });
  expect(card).toHaveTextContent("Robin's plan");
  expect(card).toHaveTextContent("Step 3 of 6: Income and Social Security");
  expect(within(card).getByRole("link", { name: "Continue" })).toHaveAttribute("href", "#/new");
});

test("home: Delete on the unfinished plan asks, then removes it", async () => {
  const server = fakeServer();
  server.wizardDraft = {
    scenario: blankDraft(SAMPLE),
    step: 1,
    created_at: "2026-12-29T10:00:00Z",
    updated_at: "2026-12-29T10:00:00Z",
  };
  window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(blankDraft(SAMPLE)));
  renderHome();
  const card = await screen.findByRole("region", { name: "Finish your new plan" });
  const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(within(card).getByRole("button", { name: "Delete" }));
  expect(ask).toHaveBeenCalledWith("Delete this unfinished plan?");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Finish your new plan" })).toBeNull(),
  );
  expect(server.wizardDraft).toBeNull();
  expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
});

test("home without an unfinished plan shows no card", async () => {
  const server = fakeServer();
  server.addPlan("Ours");
  renderHome();
  await screen.findByText("Ours", { selector: ".resume-title" });
  expect(screen.queryByRole("region", { name: "Finish your new plan" })).toBeNull();
});
