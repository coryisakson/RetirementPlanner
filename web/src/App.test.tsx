import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import App, { DISCLAIMER } from "./App";

afterEach(() => vi.restoreAllMocks());

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

test("shows health status and the disclaimer footer", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ status: "ok", engine_version: "0.0.1" }), { status: 200 }),
  );
  renderApp();
  expect(screen.getByText(DISCLAIMER)).toBeInTheDocument();
  expect(await screen.findByText("Server: ok (engine 0.0.1)")).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith("/api/health");
});

test("reports an unreachable server", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 503 }));
  renderApp();
  expect(await screen.findByText(/Server unreachable/)).toBeInTheDocument();
});
