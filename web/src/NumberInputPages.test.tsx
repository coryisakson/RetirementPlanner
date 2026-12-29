import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import Wizard from "./Wizard";
import { fakeServer, legacyLanding, saveMenuButton } from "./testServer";
import { DRAFT_KEY } from "./wizardDraft";

// Synthetic households only.
beforeEach(() => {
  legacyLanding();
  window.sessionStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

async function openPlan() {
  const server = fakeServer();
  server.addPlan("Our plan");
  render(
    <QueryClientProvider client={client()}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  const form = await screen.findByRole("form", { name: "Scenario" });
  return { server, form };
}

/** The taxpayer's box (the sample household also has a spouse's). The label's text grows by the
 * error message while the box is in error, so match its start. */
const life = (form: HTMLElement) => within(form).getAllByLabelText(/^Life expectancy \(age\)/)[0];

const clearAndLeave = (box: HTMLElement) => {
  fireEvent.change(box, { target: { value: "" } });
  fireEvent.blur(box);
};

test("life expectancy: clear, type 65, shows 65 (no 0 and no leading zero)", async () => {
  const { form } = await openPlan();
  const box = life(form);
  fireEvent.change(box, { target: { value: "" } });
  expect(box).toHaveDisplayValue("");
  fireEvent.change(box, { target: { value: "6" } });
  fireEvent.change(box, { target: { value: "65" } });
  expect(box).toHaveDisplayValue("65");
  fireEvent.blur(box);
  expect(box).toHaveDisplayValue("65");
});

test("a blank required box blocks Save and Make a copy, is listed in the issues and flagged on the results", async () => {
  const { form, server } = await openPlan();
  fireEvent.change(within(form).getByLabelText("Scenario name"), { target: { value: "Renamed" } });
  const save = screen.getByRole("button", { name: /^Save/ });
  expect(save).toBeEnabled();
  clearAndLeave(life(form));

  // Save stays clickable (UX I-S1): it goes to the box instead of saving.
  expect(save).toBeEnabled();
  expect(saveMenuButton(/Make a copy/)).toBeDisabled();
  expect(screen.getByTestId("save-blocked")).toHaveTextContent(
    "Can't save yet — 1 thing to fix: You › Life expectancy is required",
  );
  expect(screen.getByText(/do not reflect Life expectancy/)).toBeInTheDocument();
  const before = server.plans.get(1)!.detail.versions.length;
  fireEvent.click(save);
  await waitFor(() => expect(life(form)).toHaveFocus());
  expect(server.plans.get(1)!.detail.versions.length).toBe(before);
  life(form).blur();

  // The header issue count lists it and Go to field jumps to the box.
  fireEvent.click(screen.getByRole("button", { name: /issues? to review/ }));
  const rows = within(screen.getByRole("dialog", { name: "Issues" })).getAllByTestId("issue-row");
  // (The sample result's own warnings are listed too.)
  const row = rows.find((r) => /Life expectancy/.test(r.textContent ?? ""));
  expect(row).toHaveTextContent("Life expectancy (age)");
  expect(row).toHaveTextContent("Life expectancy is required");
  fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Go to field" }));
  await waitFor(() => expect(life(form)).toHaveFocus());

  // Fixing the box lifts every block.
  fireEvent.change(life(form), { target: { value: "90" } });
  expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled();
  expect(screen.queryByTestId("save-blocked")).toBeNull();
});

test("the error survives a tab switch", async () => {
  const { form } = await openPlan();
  clearAndLeave(life(form));
  fireEvent.click(screen.getByRole("tab", { name: "Income" }));
  fireEvent.click(screen.getByRole("tab", { name: "You and your household" }));
  expect(life(form)).toHaveDisplayValue("");
  expect(life(form)).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByTestId("save-blocked")).toBeInTheDocument();
});

test("wizard: Continue and the step list are blocked while a required box is blank", async () => {
  fakeServer();
  render(
    <QueryClientProvider client={client()}>
      <Wizard onCancel={vi.fn()} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "About you" });
  const box = screen.getByLabelText("Plan until age");
  clearAndLeave(box);
  expect(box).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  expect(
    within(screen.getByRole("list", { name: "Steps" })).getByRole("button", {
      name: "Review and create",
    }),
  ).toBeDisabled();
  expect(screen.getByText(/Moving on is blocked/)).toHaveTextContent("Plan until age is required");
  // Nothing was written for the blank: the draft never holds 0.
  const draft = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? "{}") as {
    taxpayer?: { life_expectancy?: number };
  };
  expect(draft.taxpayer?.life_expectancy).not.toBe(0);
  fireEvent.change(box, { target: { value: "88" } });
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
});
