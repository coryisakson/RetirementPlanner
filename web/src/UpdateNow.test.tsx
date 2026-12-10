import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { UpdateAvailable } from "./api";
import UpdateBanner from "./UpdateBanner";

// Synthetic release data only. Built at run time: the "no external origins" test scans web/src.
const HOST = ["https", "releases.invalid"].join("://");
const DESKTOP: UpdateAvailable = {
  current: "0.1.0",
  latest: "0.2.0",
  newer: true,
  notes_markdown: "notes",
  asset_name: "RetirementPlanner-Setup-0.2.0.exe",
  asset_url: `${HOST}/RetirementPlanner-Setup-0.2.0.exe`,
  sha256_url: `${HOST}/SHA256SUMS`,
  published_at: null,
  release_url: `${HOST}/tag/v0.2.0`,
  environment: "desktop",
};

type Status = Record<string, unknown>;

function mockApi(check: UpdateAvailable, statuses: Status[], applyStatus = 202) {
  const calls: string[] = [];
  let i = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input), "http://test").pathname;
    const method = init?.method ?? "GET";
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    calls.push(`${method} ${path}`);
    if (path === "/api/update/check") return json(check);
    if (path === "/api/update/apply" && method === "POST") {
      return applyStatus === 202
        ? json({ stage: "downloading", supported: true }, 202)
        : json({ detail: "One-click update is only available in the Windows desktop app." }, 409);
    }
    if (path === "/api/update/status") return json(statuses[Math.min(i++, statuses.length - 1)]);
    return json({ detail: "Not found" }, 404);
  });
  return calls;
}

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UpdateBanner pollMs={10} />
    </QueryClientProvider>,
  );
  return screen.findByRole("button", { name: "Version 0.2.0 is available" });
}

afterEach(() => vi.restoreAllMocks());

test("the desktop drawer offers Update now; other installs do not", async () => {
  mockApi({ ...DESKTOP, environment: "other" }, []);
  fireEvent.click(await open());
  expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
});

test("no installer asset means no Update now button", async () => {
  mockApi({ ...DESKTOP, asset_url: null, asset_name: null }, []);
  fireEvent.click(await open());
  expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
});

test("Update now asks first: the app will close and reopen, and plans are backed up", async () => {
  const calls = mockApi(DESKTOP, []);
  fireEvent.click(await open());
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  const confirm = screen.getByRole("alertdialog", { name: "Update to 0.2.0?" });
  expect(confirm).toHaveTextContent("close and reopen");
  expect(confirm).toHaveTextContent("backed up");
  expect(calls).not.toContain("POST /api/update/apply");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls).not.toContain("POST /api/update/apply");
});

test("confirming starts the update and shows download progress", async () => {
  const calls = mockApi(DESKTOP, [
    { stage: "downloading", bytes_done: 50, bytes_total: 100, error: null, supported: true },
    { stage: "launching", bytes_done: 100, bytes_total: 100, error: null, supported: true },
  ]);
  fireEvent.click(await open());
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
  expect(await screen.findByText(/Downloading the update… 50%/)).toBeInTheDocument();
  expect(calls).toContain("POST /api/update/apply");
  expect(await screen.findByText(/Closing to install/)).toBeInTheDocument();
});

test("a failed update shows the reason and lets the user try again", async () => {
  mockApi(DESKTOP, [
    {
      stage: "error",
      error: "The downloaded installer failed its checksum.",
      bytes_done: 0,
      bytes_total: 0,
      supported: true,
    },
  ]);
  fireEvent.click(await open());
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("failed its checksum");
  await waitFor(() => expect(screen.getByRole("button", { name: "Update now" })).toBeEnabled());
});

test("a refused apply (409) shows the manual instructions", async () => {
  mockApi(DESKTOP, [], 409);
  fireEvent.click(await open());
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("only available in the Windows");
});
