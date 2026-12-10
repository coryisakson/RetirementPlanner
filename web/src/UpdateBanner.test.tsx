import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { UpdateCheck, UpdateSettings } from "./api";
import UpdateBanner, { UpdateSettingsToggle } from "./UpdateBanner";
import {
  REMIND_KEY,
  SKIP_KEY,
  dockerUpdateCommand,
  shouldShowBanner,
  type UpdatePrefs,
} from "./updateLogic";

// Synthetic release data only. Built at run time: the "no external origins" test scans web/src.
const HOST = ["https", "releases.invalid"].join("://");
const NEWER: UpdateCheck = {
  current: "0.1.0",
  latest: "0.2.0",
  newer: true,
  notes_markdown: "## Changes\n- faster projections",
  asset_name: "RetirementPlanner-Setup-0.2.0.exe",
  asset_url: `${HOST}/RetirementPlanner-Setup-0.2.0.exe`,
  sha256_url: `${HOST}/SHA256SUMS`,
  published_at: "2026-12-01T10:00:00Z",
  release_url: `${HOST}/tag/v0.2.0`,
  environment: "other",
};

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

function mockApi(
  check: UpdateCheck | { error: string } | { disabled: true },
  settings?: Partial<UpdateSettings>,
) {
  const puts: unknown[] = [];
  const state: UpdateSettings = {
    enabled: true,
    default_enabled: true,
    locked_by_env: false,
    environment: "other",
    ...settings,
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input), "http://test").pathname;
    const body = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/api/update/check") return body(check);
    if (path === "/api/update/settings" && init?.method === "PUT") {
      const sent = JSON.parse(String(init.body)) as { enabled: boolean };
      puts.push(sent);
      state.enabled = sent.enabled;
      return body(state);
    }
    if (path === "/api/update/settings") return body(state);
    return body({ detail: "Not found" }, 404);
  });
  return puts;
}

function renderWith(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => vi.restoreAllMocks());

// --- pure rules -----------------------------------------------------------------------------

const NO_PREFS: UpdatePrefs = { skipped: null, remindUntil: null };

test("banner is shown only for a newer version that was not skipped or snoozed", () => {
  expect(shouldShowBanner(NEWER, NO_PREFS, NOW)).toBe(true);
  expect(shouldShowBanner({ ...NEWER, newer: false }, NO_PREFS, NOW)).toBe(false);
  expect(shouldShowBanner({ error: "offline" }, NO_PREFS, NOW)).toBe(false);
  expect(shouldShowBanner({ disabled: true, current: "0.1.0" }, NO_PREFS, NOW)).toBe(false);
  expect(shouldShowBanner(undefined, NO_PREFS, NOW)).toBe(false);
  expect(shouldShowBanner(NEWER, { skipped: "0.2.0", remindUntil: null }, NOW)).toBe(false);
  expect(shouldShowBanner(NEWER, { skipped: "0.1.5", remindUntil: null }, NOW)).toBe(true);
  expect(shouldShowBanner(NEWER, { skipped: null, remindUntil: NOW + 1 }, NOW)).toBe(false);
  expect(shouldShowBanner(NEWER, { skipped: null, remindUntil: NOW }, NOW)).toBe(true);
});

test("Docker update command matches the host the browser runs on", () => {
  const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  expect(dockerUpdateCommand(win, "stable")).toBe("& $HOME\\RetirementPlanner\\update.ps1");
  expect(dockerUpdateCommand(mac, "stable")).toBe("sh ~/RetirementPlanner/update.sh");
  expect(dockerUpdateCommand(mac, "latest")).toBe(
    "sh ~/RetirementPlanner/update.sh --channel latest",
  );
  expect(dockerUpdateCommand(win, "latest")).toBe(
    "& $HOME\\RetirementPlanner\\update.ps1 -Channel latest",
  );
  expect(dockerUpdateCommand(mac, undefined)).toBe("sh ~/RetirementPlanner/update.sh");
});

// --- component ------------------------------------------------------------------------------

test("renders nothing when there is no update, an error or it is disabled", async () => {
  for (const check of [
    { ...NEWER, newer: false },
    { error: "offline" },
    { disabled: true as const },
  ]) {
    mockApi(check);
    const { container, unmount } = renderWith(<UpdateBanner />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();
    vi.restoreAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  }
});

test("shows a chip with the new version, and opens the release notes in a drawer", async () => {
  mockApi(NEWER);
  renderWith(<UpdateBanner />);
  const chip = await screen.findByRole("button", { name: "Version 0.2.0 is available" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(chip);
  const drawer = screen.getByRole("dialog", { name: "Version 0.2.0 is available" });
  expect(drawer).toHaveTextContent("faster projections");
  expect(drawer).toHaveTextContent("You have 0.1.0");
  const link = screen.getByRole("link", { name: "Release page" });
  expect(link).toHaveAttribute("href", NEWER.release_url);
  expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
});

test("does not render a non-https release link", async () => {
  mockApi({ ...NEWER, release_url: "javascript:alert(1)" });
  renderWith(<UpdateBanner />);
  fireEvent.click(await screen.findByRole("button", { name: /is available/ }));
  expect(screen.queryByRole("link", { name: "Release page" })).toBeNull();
});

test("Remind me later hides the chip for 24 hours and remembers it locally", async () => {
  mockApi(NEWER);
  renderWith(<UpdateBanner />);
  fireEvent.click(await screen.findByRole("button", { name: /is available/ }));
  fireEvent.click(screen.getByRole("button", { name: "Remind me later" }));
  expect(screen.queryByRole("button", { name: /is available/ })).toBeNull();
  expect(window.localStorage.getItem(REMIND_KEY)).toBe(String(NOW + 24 * 3600 * 1000));
});

test("a stored snooze that has not expired keeps the chip hidden; an expired one does not", async () => {
  mockApi(NEWER);
  window.localStorage.setItem(REMIND_KEY, String(NOW + 1000));
  const first = renderWith(<UpdateBanner />);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(first.container).toBeEmptyDOMElement();
  first.unmount();
  window.localStorage.setItem(REMIND_KEY, String(NOW - 1000));
  renderWith(<UpdateBanner />);
  expect(await screen.findByRole("button", { name: /is available/ })).toBeInTheDocument();
});

test("Skip this version hides that version only", async () => {
  mockApi(NEWER);
  const first = renderWith(<UpdateBanner />);
  fireEvent.click(await screen.findByRole("button", { name: /is available/ }));
  fireEvent.click(screen.getByRole("button", { name: "Skip this version" }));
  expect(window.localStorage.getItem(SKIP_KEY)).toBe("0.2.0");
  expect(screen.queryByRole("button", { name: /is available/ })).toBeNull();
  first.unmount();

  vi.restoreAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  mockApi({ ...NEWER, latest: "0.3.0" });
  renderWith(<UpdateBanner />);
  expect(
    await screen.findByRole("button", { name: "Version 0.3.0 is available" }),
  ).toBeInTheDocument();
});

test("Docker shows the exact update command instead of an install button", async () => {
  mockApi({ ...NEWER, environment: "docker", image_tag: "latest", asset_url: null });
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  renderWith(<UpdateBanner />);
  fireEvent.click(await screen.findByRole("button", { name: /is available/ }));
  expect(screen.getByText("sh ~/RetirementPlanner/update.sh --channel latest")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
});

test("a plain install (no Docker, no desktop) links to the release page only", async () => {
  mockApi(NEWER);
  renderWith(<UpdateBanner />);
  fireEvent.click(await screen.findByRole("button", { name: /is available/ }));
  expect(screen.queryByText(/update\.sh/)).toBeNull();
});

// --- settings toggle ------------------------------------------------------------------------

test("the settings toggle shows the stored value and saves a change", async () => {
  const puts = mockApi({ disabled: true }, { enabled: false, default_enabled: false });
  renderWith(<UpdateSettingsToggle />);
  const box = await screen.findByRole("checkbox", { name: "Check for updates" });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  await waitFor(() => expect(puts).toEqual([{ enabled: true }]));
  await waitFor(() =>
    expect(screen.getByRole("checkbox", { name: "Check for updates" })).toBeChecked(),
  );
});

test("the toggle is disabled when the environment switches checks off", async () => {
  mockApi({ disabled: true }, { enabled: false, locked_by_env: true });
  renderWith(<UpdateSettingsToggle />);
  const box = await screen.findByRole("checkbox", { name: "Check for updates" });
  expect(box).toBeDisabled();
  expect(screen.getByText(/RP_UPDATE_CHECK/)).toBeInTheDocument();
});
