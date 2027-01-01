import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import Wizard from "./Wizard";
import { fakeServer, renderWithClient, setPhone } from "./testServer";

afterEach(() => {
  vi.restoreAllMocks();
});

function renderWizard() {
  renderWithClient(<Wizard onCancel={vi.fn()} />);
}

const INTRO = /About 5 minutes/;

test("on a phone the intro shows on step 1 only and the stepper is one line", async () => {
  setPhone(true);
  fakeServer();
  renderWizard();
  expect(await screen.findByRole("heading", { name: "About you" })).toBeInTheDocument();
  expect(screen.getByText(INTRO)).toBeInTheDocument();
  expect(screen.getByText("Step 1 of 6 · About you")).toBeInTheDocument();
  const steps = screen.getByRole("list", { name: "Steps" });
  expect(steps.closest("details")).not.toHaveAttribute("open");

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.queryByText(INTRO)).toBeNull();
  expect(screen.getByText("Step 3 of 6 · Income and Social Security")).toBeInTheDocument();
});

test("on a phone the Spending warning sits behind a short summary", async () => {
  setPhone(true);
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("heading", { name: "Your spending" })).toBeInTheDocument();
  const note = screen.getByTestId("spending-note");
  const fold = note.closest("details")!;
  expect(fold).not.toHaveAttribute("open");
  expect(fold.querySelector("summary")?.textContent).toMatch(/what the plan already counts/);
});

test("wider screens show the intro on step 1 only, the step list open and the warning open", async () => {
  setPhone(false);
  fakeServer();
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.getByText(INTRO)).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Steps" }).closest("details")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.queryByText(INTRO)).toBeNull();
  expect(screen.getByText("Step 2 of 6 · Your savings")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByTestId("spending-note").closest("details")).toHaveAttribute("open");
});
