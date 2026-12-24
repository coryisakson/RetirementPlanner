import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, type FakeServer } from "./testServer";
import type { Scenario } from "./api";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
}

function puts(server: FakeServer) {
  return server.fetchMock.mock.calls
    .filter(([u, i]) => String(u) === "/api/plans/1/draft" && (i as RequestInit).method === "PUT")
    .map(([, i]) => ({
      ifMatch: new Headers((i as RequestInit).headers).get("If-Match"),
      scenario: (JSON.parse(String((i as RequestInit).body)) as { scenario: Scenario }).scenario,
    }));
}

/** The server's draft moves on behind the editor's back, as a chat edit would do it. */
function chatEdit(server: FakeServer, annual: string, rev: number) {
  const d = server.plans.get(1)!.detail;
  const scenario = { ...SAMPLE, spending: { ...SAMPLE.spending, annual } };
  d.draft = { scenario, base_version: 1, updated_at: "2026-12-24T00:00:00Z", rev };
  d.has_draft = true;
  d.draft_rev = rev;
}

test("autosave sends the draft revision it last saw", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "77000" },
  });
  await waitFor(() => expect(puts(server)).toHaveLength(1));
  expect(puts(server)[0].ifMatch).toBe("0");
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "78000" },
  });
  await waitFor(() => expect(puts(server)).toHaveLength(2));
  expect(puts(server)[1].ifMatch).toBe("1");
});

test("a 409 reloads the draft and reapplies my unsaved field on another path", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  chatEdit(server, "88000", 5);
  fireEvent.change(screen.getByLabelText("Inflation rate (%)"), { target: { value: "3" } });
  await waitFor(() => expect(puts(server).length).toBeGreaterThanOrEqual(2), { timeout: 4000 });
  const [stale, retry] = puts(server);
  expect(stale.ifMatch).toBe("0");
  expect(retry.ifMatch).toBe("5");
  // The chat's spending and my inflation are both in what was saved on top of rev 5.
  expect(retry.scenario.spending.annual).toBe("88000");
  expect(retry.scenario.assumptions.inflation).not.toBe(SAMPLE.assumptions.inflation);
  expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(88000);
  expect(screen.queryByText(/choose which to keep/)).not.toBeInTheDocument();
});

test("the same field changed on both sides asks which to keep", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  chatEdit(server, "88000", 5);
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "99000" },
  });
  expect(await screen.findByText(/choose which to keep/)).toBeInTheDocument();
  expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(88000);
  fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(99000),
  );
  await waitFor(
    () =>
      expect(
        puts(server).some((p) => p.ifMatch === "5" && p.scenario.spending.annual === "99000"),
      ).toBe(true),
    { timeout: 4000 },
  );
});
