import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import VersionLine from "./VersionLine";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(body: object) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body)));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VersionLine />
    </QueryClientProvider>,
  );
}

test("shows the release, its date and the short build id", async () => {
  show({ release: "1.2.3", released: "2026-01-02", build: "abcdef0123456" });
  expect(await screen.findByTestId("version")).toHaveTextContent(
    "Version 1.2.3 · released 2026-01-02 · build abcdef0",
  );
});

test("leaves out what is unknown", async () => {
  show({ release: "1.2.3", build: "dev" });
  expect((await screen.findByTestId("version")).textContent).toBe("Version 1.2.3");
});
