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
  const line = await screen.findByText("Server: ok (engine 0.0.1)");
  // A healthy server line lives in the footer, not the header.
  expect(line.closest("footer")).not.toBeNull();
  expect(screen.queryByTestId("health-alert")).toBeNull();
  expect(fetch).toHaveBeenCalledWith("/api/health");
  expect(await screen.findByRole("table", { name: "Plans" })).toBeInTheDocument();
});

test("opening a plan puts it in the URL hash, and the hash reopens it", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  const first = renderApp();
  fireEvent.click(await screen.findByRole("link", { name: "Baseline" }));
  // The plan opens on the Overview, so the (still mounted) inputs are in the hidden group.
  expect(await screen.findByRole("form", { name: "Scenario", hidden: true })).toBeInTheDocument();
  expect(window.location.hash).toBe("#/plans/1");

  first.unmount();
  renderApp(); // reload with the same hash
  expect(await screen.findByRole("form", { name: "Scenario", hidden: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "← All plans" }));
  expect(await screen.findByRole("table", { name: "Plans" })).toBeInTheDocument();
});

test("New plan (guided) opens the wizard at #/new and Cancel returns to the list", async () => {
  window.sessionStorage.clear();
  fakeServer().addPlan("Baseline");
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

function goto(hash: string) {
  window.location.hash = hash;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

test.each([
  ["the plans list", "#/", "Let’s sketch your retirement, one year at a time."],
  ["compare", "#/compare", "Compare plans and versions"],
  ["the places library", "#/places", "Places library"],
  ["the wizard", "#/new", "About you"],
])("%s has one skip link that focuses main and leaves the hash alone", async (_n, hash, title) => {
  window.sessionStorage.clear();
  fakeServer();
  renderApp();
  goto(hash);
  expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  const skips = screen.getAllByRole("button", { name: "Skip to content" });
  expect(skips).toHaveLength(1);
  fireEvent.click(skips[0]);
  expect(screen.getByRole("main")).toHaveFocus();
  expect(window.location.hash).toBe(hash);
});

test("a plan page keeps its own single skip link", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  window.location.hash = "#/plans/1";
  renderApp();
  expect(await screen.findByRole("form", { name: "Scenario" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Skip to content" })).toHaveLength(1);
  expect(document.querySelectorAll("#main-content")).toHaveLength(1);
});

// The spacer's height is var(--overview-h) in styles.css, the same variable as the header; vitest
// does not load CSS, so only the placement is testable here.
test("on a plan page the spacer comes before the app header", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  window.location.hash = "#/plans/1";
  const { container } = renderApp();
  await screen.findByRole("form", { name: "Scenario", hidden: true });
  const layout = container.querySelector(".layout")!;
  const spacer = layout.querySelector(".overview-spacer");
  expect(spacer).not.toBeNull();
  // The fixed header covers the top of the document, so the spacer must precede the app title.
  const title = layout.querySelector("header")!;
  expect(spacer!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(layout.querySelectorAll(".overview-spacer")).toHaveLength(1);
});

test("the plans list has no spacer (no fixed header there)", async () => {
  fakeServer().addPlan("Baseline");
  const { container } = renderApp();
  await screen.findByRole("table", { name: "Plans" });
  expect(container.querySelector(".overview-spacer")).toBeNull();
});

test("reports an unreachable server", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 503 }));
  renderApp();
  expect(await screen.findByText(/Server unreachable/)).toBeInTheDocument();
});

test("a server that is not ok is flagged in the header, where it is actionable", async () => {
  const server = fakeServer();
  const handler = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) =>
    new URL(String(input), "http://test").pathname === "/api/health"
      ? new Response(JSON.stringify({ status: "degraded", engine_version: "0.0.1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      : handler(input, init),
  );
  renderApp();
  const alert = await screen.findByTestId("health-alert");
  expect(alert).toHaveTextContent("Server: degraded (engine 0.0.1)");
  expect(alert.closest("header")).not.toBeNull();
  expect(screen.queryByTestId("health")).toBeNull();
});
