import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import Wizard from "./Wizard";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";
import css from "./styles.css?raw";
import { DRAFT_KEY, blankDraft } from "./wizardDraft";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

function renderWizard(onCancel = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (
    <QueryClientProvider client={client}>
      <Wizard onCancel={onCancel} />
    </QueryClientProvider>
  );
  const view = render(ui);
  return { onCancel, view, ui };
}

test("the blank draft keeps the sample's valid shape but clears the household", () => {
  const draft = blankDraft({
    ...SAMPLE,
    spending: { ...SAMPLE.spending, one_off: [{ name: "Roof" } as never] },
    properties: [{ name: "Cabin" } as never],
    location_timeline: [{ location_id: "x" } as never],
    mortgage: { balance: "1" } as never,
    home: { value: "1" } as never,
  });
  expect(draft.accounts).toEqual([]);
  expect(draft.spouse).toBeNull();
  expect((draft.health?.coverage ?? []).some((c) => c.person === "spouse")).toBe(false);
  expect(draft.filing_status).toBe("single");
  expect(draft.spending.one_off).toEqual([]);
  expect(draft.properties).toEqual([]);
  expect(draft.location_timeline).toEqual([]);
  expect(draft.mortgage).toBeNull();
  expect(draft.home).toBeNull();
  expect(draft.assumptions).toEqual(SAMPLE.assumptions);
  // I-S2 (D1): the person starts empty; only the plan-until age is a starting value.
  expect(draft.taxpayer).toEqual({
    name: "",
    birth_date: "",
    retirement_date: null,
    wages: "0.00",
    life_expectancy: SAMPLE.taxpayer.life_expectancy,
    social_security: null,
  });
  expect(draft.spending.annual).toBe(SAMPLE.spending.annual);
  expect(SAMPLE.accounts.length).toBeGreaterThan(0); // the sample itself is not mutated
});

test("Continue, Back and the step list move between the steps and update the progress", async () => {
  fakeServer();
  renderWizard();
  expect(await screen.findByRole("heading", { name: "About you" })).toBeInTheDocument();
  expect(screen.getByText("Step 1 of 6 · About you")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("heading", { name: "Your savings" })).toBeInTheDocument();
  expect(screen.getByText("Step 2 of 6 · Your savings")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("heading", { name: "Income and Social Security" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("heading", { name: "Your savings" })).toBeInTheDocument();

  const list = screen.getByRole("list", { name: "Steps" });
  fireEvent.click(within(list).getByRole("button", { name: "Review and create" }));
  expect(screen.getByRole("heading", { name: "Review and create" })).toBeInTheDocument();
  expect(screen.getByText("Step 6 of 6 · Review and create")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
});

test("the step list marks the current step and focus follows to the heading", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  const items = screen.getAllByRole("listitem");
  expect(items[0]).toHaveAttribute("aria-current", "step");
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "step");
  expect(screen.getAllByRole("listitem")[0]).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("heading", { name: "Your savings" })).toHaveFocus();
});

test("passed steps are marked and the step list is an unstyled, spaced list", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  const items = () => within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
  const passed = (li: Element) => li.classList.contains("done") || li.classList.contains("skipped");
  expect(items().some(passed)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  // Nothing was entered, so both passed steps are "skipped" (a ✓ needs the step filled in).
  expect(items().map(passed)).toEqual([true, true, false, false, false, false]);
  expect(items()[0]).toHaveTextContent("(skipped)");
  expect(items()[2]).not.toHaveTextContent("(skipped)");
  // Each step label is its own button, so labels cannot run together.
  expect(items()[0].querySelectorAll("button")).toHaveLength(1);

  const rule = (sel: string) =>
    new RegExp(`(?:^|\\n)${sel.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  expect(rule(".wizard-steps")).toMatch(/list-style: none/);
  expect(rule(".wizard-steps")).toMatch(/gap: [^;]*1\.5rem/);
  expect(rule(".wizard-steps li.skipped::before")).toMatch(/content:/);
});

test("disabled buttons use explicit colours, not opacity, and controls share one height", () => {
  const block = /button:disabled,[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(block).toMatch(/background: var\(--bg-muted\)/);
  expect(block).toMatch(/color: var\(--fg-muted\)/);
  expect(block).toMatch(/opacity: 1/);
  expect(css).toMatch(/--color-action:/);
  expect(css).toMatch(/--color-link:/);
  expect(css).toMatch(/--shadow-1:/);
  const shared = /(?:^|\n)button,\s*select,\s*input[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(shared).toMatch(/min-height: var\(--control-h\)/);
  expect(shared).toMatch(/border-radius: var\(--control-radius\)/);
});

test("the draft and step survive a remount", async () => {
  fakeServer();
  const first = renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(window.sessionStorage.getItem(DRAFT_KEY)).not.toBeNull());
  first.view.unmount();

  renderWizard();
  expect(await screen.findByRole("heading", { name: "Your savings" })).toBeInTheDocument();
  expect(JSON.parse(window.sessionStorage.getItem(DRAFT_KEY)!).accounts).toEqual([]);
});

test("Cancel clears the draft and returns to the list", async () => {
  fakeServer();
  const { onCancel } = renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" })); // a stored draft needs progress
  await waitFor(() => expect(window.sessionStorage.getItem(DRAFT_KEY)).not.toBeNull());
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(onCancel).toHaveBeenCalled());
  expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
});

test("a11y: named step list and progress, text status, focus on the heading for every move", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  const list = screen.getByRole("list", { name: "Steps" });
  expect(list.tagName).toBe("OL");
  expect(screen.getByRole("progressbar", { name: "Step 1 of 6 · About you" })).toHaveAttribute(
    "value",
    "1",
  );
  // The current step is also said in words, not only by style.
  expect(within(list).getByText("(current step)")).toBeInTheDocument();

  fireEvent.click(within(list).getByRole("button", { name: "Review and create" }));
  expect(screen.getByRole("heading", { name: "Review and create" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("heading", { name: "Markets" })).toHaveFocus();
  fireEvent.click(within(list).getByRole("button", { name: "Your savings" }));
  expect(screen.getByRole("heading", { name: "Your savings" })).toHaveFocus();
});

test("sets expectations: time estimate, what stays in the browser, what starts from samples", async () => {
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.getByText(/about 5 minutes/i)).toBeInTheDocument();
  expect(
    screen.getByText(
      /after this first step your answers are saved on your server as you go, so you can finish later/i,
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/returns, inflation, spending and the plan-until age start from typical/i),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/everything about you, your savings and heirs starts empty/i),
  ).toBeInTheDocument();
  expect(screen.queryByText(/nothing is saved until you finish/i)).toBeNull();
});

test("a fresh blank draft is named My plan, never the sample's name", async () => {
  expect(blankDraft({ ...SAMPLE, name: "Sample: MFJ, one still working" }).name).toBe("My plan");
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.getByLabelText("Plan name")).toHaveValue("My plan");
  expect(screen.queryByText(/continuing your unfinished plan/i)).toBeNull();
});

test("a stored draft shows the continuing notice, and Start over clears it and resets the fields", async () => {
  fakeServer();
  const first = renderWizard();
  const name = await screen.findByLabelText("Plan name");
  fireEvent.change(name, { target: { value: "Ours" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(JSON.parse(window.sessionStorage.getItem(DRAFT_KEY)!).name).toBe("Ours"),
  );
  first.view.unmount();

  renderWizard();
  expect(await screen.findByText(/continuing your unfinished plan/i)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Your savings" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  expect(screen.queryByText(/continuing your unfinished plan/i)).toBeNull();
  expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(screen.getByRole("heading", { name: "About you" })).toBeInTheDocument();
  expect(screen.getByLabelText("Plan name")).toHaveValue("My plan");
});
