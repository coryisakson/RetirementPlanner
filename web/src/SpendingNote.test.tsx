import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EXPLAINERS, HELP, SPENDING_NOTE } from "./help";
import ProjectionPage from "./ProjectionPage";
import Wizard from "./Wizard";
import { fakeServer } from "./testServer";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/#/plans/1");
});
afterEach(() => vi.restoreAllMocks());

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

test("the note says what the plan already calculates and what to enter", () => {
  expect(SPENDING_NOTE).toMatch(
    /^Spending does NOT include health premiums or out-of-pocket medical costs, your mortgage, property tax, or income tax/,
  );
  for (const word of ["mortgage", "property tax", "rental expenses", "income tax"]) {
    expect(SPENDING_NOTE).toContain(word);
  }
  expect(SPENDING_NOTE).toContain("Enter only everyday living costs.");
  // Premiums are now charged by the engine (schema 26), so the note says to leave them out.
  expect(SPENDING_NOTE).not.toMatch(/include what you pay in everyday spending/);
  expect(SPENDING_NOTE).toContain("Health costs");
});

test("the note shows in the Budget and Market panel", async () => {
  fakeServer().addPlan("Synthetic plan");
  render(
    <QueryClientProvider client={client()}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  await screen.findByRole("region", { name: "Strategy bar" });
  const panel = screen.getByRole("region", { name: "Budget and Market" });
  fireEvent.click(within(panel).getByRole("button", { name: /Budget and Market/ }));
  expect(within(panel).getByTestId("spending-note")).toHaveTextContent(SPENDING_NOTE);
  expect(within(panel).getByTestId("spending-note")).toBeVisible();
});

test("the note shows in the wizard's Spending step", async () => {
  fakeServer();
  render(
    <QueryClientProvider client={client()}>
      <Wizard onCancel={vi.fn()} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "About you" });
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByRole("heading", { name: "Spending" })).toBeInTheDocument();
  expect(screen.getByTestId("spending-note")).toHaveTextContent(SPENDING_NOTE);
  expect(screen.getByTestId("spending-note")).toBeVisible();
});

test("the annual spending help and the Spending explainer carry the same advice", () => {
  expect(HELP["spending.annual"].short).toContain("Does not include health premiums");
  expect(HELP["spending.annual"].short.length).toBeLessThanOrEqual(240);
  expect(EXPLAINERS.spending.body).toContain(SPENDING_NOTE);
});
