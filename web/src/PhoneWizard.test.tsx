import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import Wizard from "./Wizard";
import { fakeServer } from "./testServer";

// jsdom has no matchMedia: stub a phone-width match.
function phone(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  // @ts-expect-error -- remove the stub again
  delete window.matchMedia;
});

function renderWizard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Wizard onCancel={vi.fn()} />
    </QueryClientProvider>,
  );
}

const INTRO = /About 5 minutes/;

test("on a phone the intro shows on step 1 only and the stepper is one line", async () => {
  phone(true);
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
  phone(true);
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
  phone(false);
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
