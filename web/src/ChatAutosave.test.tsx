import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import { setChatNotice, type DraftChanged } from "./chatNoticeStore";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding } from "./testServer";

class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, ((m: MessageEvent<string>) => void)[]>();
  constructor(public url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {}
  emit(type: string, data: unknown) {
    const m = { data: JSON.stringify(data) } as MessageEvent<string>;
    this.listeners.get(type)?.forEach((fn) => fn(m));
  }
}

beforeEach(() => {
  legacyLanding();
  window.location.hash = "";
  FakeEventSource.last = null;
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setChatNotice(null);
});

const change = (over: Partial<DraftChanged> = {}): DraftChanged => ({
  plan_id: 1,
  rev: 3,
  source: "chat",
  summary: "set Yearly spending to $91,000",
  paths: ["spending.annual"],
  deltas: null,
  ...over,
});

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

test("the chat autosave switch is off by default and saves the choice", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  let enabled = false;
  const original = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/settings/chat-autosave") {
      if (init?.method === "PUT") enabled = JSON.parse(String(init.body)).enabled;
      return new Response(JSON.stringify({ enabled }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return original(input, init);
  });
  renderApp();
  const box = await screen.findByRole("checkbox", { name: "Save a version after each chat edit" });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  await waitFor(() => expect(box).toBeChecked());
  expect(enabled).toBe(true);
});

function mockClaude(status: object | null, enabled = false) {
  const server = fakeServer();
  server.addPlan("Our plan");
  const original = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) => {
    const json = (body: unknown, code = 200) =>
      new Response(JSON.stringify(body), { status: code });
    if (String(input) === "/api/settings/chat-autosave") return json({ enabled });
    if (String(input) === "/api/assistant/claude-desktop") {
      return status ? json(status) : json({ detail: "x" }, 500);
    }
    return original(input, init);
  });
}

const TOGGLE = { name: "Save a version after each chat edit" };

test("the chat autosave switch is shown without a note when Claude Desktop is connected", async () => {
  mockClaude({ supported: true, connected: true, claude_found: true });
  renderApp();
  await screen.findByRole("checkbox", TOGGLE);
  await screen.findByRole("region", { name: "Claude Desktop" });
  expect(screen.queryByText(/only matters when an AI assistant/i)).toBeNull();
});

test("the chat autosave switch is hidden when Claude Desktop is known not to be connected", async () => {
  mockClaude({ supported: true, connected: false, claude_found: true });
  renderApp();
  await screen.findByRole("region", { name: "Claude Desktop" });
  expect(screen.queryByRole("checkbox", TOGGLE)).toBeNull();
});

test("an enabled chat autosave switch stays visible even when Claude is not connected", async () => {
  mockClaude({ supported: true, connected: false, claude_found: true }, true);
  renderApp();
  expect(await screen.findByRole("checkbox", TOGGLE)).toBeChecked();
});

test("where Claude status is unavailable the switch stays with a one-line explanation", async () => {
  mockClaude({ supported: false, connected: false, claude_found: false });
  renderApp();
  await screen.findByRole("checkbox", TOGGLE);
  expect(screen.getByText(/only matters when an AI assistant/i)).toBeInTheDocument();
});

test("the footer toggles carry no separator dot that could wrap alone, and the note describes the switch", async () => {
  mockClaude({ supported: false, connected: false, claude_found: false });
  renderApp();
  const box = await screen.findByRole("checkbox", TOGGLE);
  expect(document.querySelector("footer")!.textContent).not.toContain("·");
  expect(box).toHaveAccessibleDescription(/only matters when an AI assistant/i);
});

test("a notice for an autosaved edit names the version instead of offering Undo", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderApp();
  await screen.findByRole("table", { name: "Plans" });
  act(() => setChatNotice(change({ saved_version: 2 })));
  expect(await screen.findByText(/Saved as version 2/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("a plan page on the newest version follows a version saved by the chat autosave", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  window.location.hash = "#/plans/1";
  renderApp();
  await screen.findByRole("form", { name: "Scenario", hidden: true });
  expect(await screen.findByText(/All saved · version 1/)).toBeInTheDocument();
  const edited = { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "91000" } };
  server.saveVersion(1, edited, "Auto-saved after chat edit: x");
  FakeEventSource.last!.emit("draft.changed", change({ rev: 2, saved_version: 2 }));
  expect(await screen.findByText(/All saved · version 2/)).toBeInTheDocument();
  expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(91000);
});
