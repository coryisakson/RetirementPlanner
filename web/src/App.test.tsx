import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App, { DISCLAIMER } from "./App";
import { fakeServer, legacyLanding } from "./testServer";

beforeEach(() => {
  legacyLanding();
  window.location.hash = "";
});
afterEach(() => vi.restoreAllMocks());

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

test("shows health status, the disclaimer footer and the plans list", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderApp();
  expect(screen.getByText(DISCLAIMER)).toBeInTheDocument();
  expect(await screen.findByText("Server: ok (engine 0.0.1)")).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith("/api/health");
  expect(await screen.findByRole("table", { name: "Plans" })).toBeInTheDocument();
});

test("opening a plan puts it in the URL hash, and the hash reopens it", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  const first = renderApp();
  fireEvent.click(await screen.findByRole("button", { name: "Baseline" }));
  expect(await screen.findByRole("form", { name: "Scenario" })).toBeInTheDocument();
  expect(window.location.hash).toBe("#/plans/1");

  first.unmount();
  renderApp(); // reload with the same hash
  expect(await screen.findByRole("form", { name: "Scenario" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "← All plans" }));
  expect(await screen.findByRole("table", { name: "Plans" })).toBeInTheDocument();
});

test("New plan (guided) opens the wizard at #/new and Cancel returns to the list", async () => {
  window.sessionStorage.clear();
  fakeServer();
  renderApp();
  const entry = await screen.findByRole("link", { name: "New plan (guided)" });
  expect(entry).toHaveAttribute("href", "#/new");
  window.location.hash = "#/new";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(await screen.findByRole("heading", { name: "About you" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Plan overview" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(window.location.hash).toBe("#/");
});

test("reports an unreachable server", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 503 }));
  renderApp();
  expect(await screen.findByText(/Server unreachable/)).toBeInTheDocument();
});
