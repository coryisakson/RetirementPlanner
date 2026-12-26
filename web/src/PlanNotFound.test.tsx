import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "./api";
import ProjectionPage from "./ProjectionPage";
import { retryUnlessNotFound } from "./queryRetry";
import { fakeServer, legacyLanding } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

test("retry rule: a 404 is not retried, other errors get three tries", () => {
  const notFound = new ApiError("plan not found", 404);
  expect(retryUnlessNotFound(0, notFound)).toBe(false);
  expect(retryUnlessNotFound(0, new ApiError("boom", 500))).toBe(true);
  expect(retryUnlessNotFound(2, new Error("network"))).toBe(true);
  expect(retryUnlessNotFound(3, new Error("network"))).toBe(false);
});

test("a deleted plan says so at once, with a way back, and asks the server once", async () => {
  const server = fakeServer();
  // The app's own retry rule, with no delay so a (wrong) retry would show up quickly.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: retryUnlessNotFound, retryDelay: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={99} onOpenPlan={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This plan was not found. It may have been deleted.",
  );
  expect(screen.getByRole("link", { name: "All plans" })).toHaveAttribute("href", "#/");
  await new Promise((r) => setTimeout(r, 50));
  const asked = server.fetchMock.mock.calls.filter(([u]) => String(u) === "/api/plans/99");
  expect(asked).toHaveLength(1);
});

test("loading the plan is announced as a status", () => {
  fakeServer().addPlan("Synthetic plan");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} onOpenPlan={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Loading the plan…");
});
