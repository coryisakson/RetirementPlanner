import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import { setChatNotice, type DraftChanged } from "./chatNoticeStore";
import { navigateHash, onDraftChanged, startEventStream } from "./events";
import { CHANGED_CLASS, markChanged, snapshotFields } from "./highlightChanged";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding } from "./testServer";

class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, ((m: MessageEvent<string>) => void)[]>();
  closed = false;
  constructor(public url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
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
  summary: "added a Roth IRA, $40,000",
  paths: ["accounts[roth-9].account.balance"],
  deltas: { net_to_heirs: { before: "100000", after: "140000" } },
  ...over,
});

test("navigateHash builds a tab link for the plan in the event or the open plan", () => {
  expect(navigateHash({ group: "in", tab: "accounts" }, "#/plans/4?out=overview")).toBe(
    "#/plans/4?in=accounts",
  );
  expect(navigateHash({ plan_id: 2, group: "out", tab: "cliffs" }, "#/")).toBe(
    "#/plans/2?out=cliffs",
  );
  expect(navigateHash({ group: "in", tab: "accounts" }, "#/")).toBe("#/");
});

test("a chat event refetches a plan the cache has an older revision of; own autosaves do not", () => {
  const client = new QueryClient();
  const spy = vi.spyOn(client, "invalidateQueries");
  client.setQueryData(["plan", 1], { id: 1, draft_rev: 3 });
  onDraftChanged(client, change({ rev: 3, source: "ui" }));
  expect(spy).not.toHaveBeenCalled();
  onDraftChanged(client, change({ rev: 4 }));
  expect(spy).toHaveBeenCalledWith({ queryKey: ["plan", 1] });
});

test("the stream applies draft.changed and ui.navigate and closes on cleanup", () => {
  const client = new QueryClient();
  const spy = vi.spyOn(client, "invalidateQueries");
  const stop = startEventStream(client);
  const es = FakeEventSource.last!;
  expect(es.url).toBe("/api/events");
  es.emit("draft.changed", change());
  expect(spy).toHaveBeenCalled();
  window.location.hash = "#/plans/1";
  es.emit("ui.navigate", { group: "in", tab: "accounts" });
  expect(window.location.hash).toBe("#/plans/1?in=accounts");
  stop();
  expect(es.closed).toBe(true);
});

test("the notice says what chat changed with the headline deltas, and Undo calls the server", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const undo = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === "/api/plans/1/undo") {
      const plan = server.plans.get(1)!.detail;
      return new Response(
        JSON.stringify({ change: { rev: 4, source: "ui", summary: "Undid: x" }, plan }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return undo(input, init);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  act(() => setChatNotice(change()));
  expect(await screen.findByText("From chat: added a Roth IRA, $40,000")).toBeInTheDocument();
  expect(screen.getByText(/Net to heirs \$100,000 → \$140,000/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(screen.queryByText(/From chat:/)).not.toBeInTheDocument());
  expect(
    server.fetchMock.mock.calls.some(
      ([u, i]) => String(u) === "/api/plans/1/undo" && (i as RequestInit).method === "POST",
    ),
  ).toBe(true);
});

test("markChanged highlights fields whose value changed or that are new, then clears them", () => {
  vi.useFakeTimers();
  const root = document.createElement("div");
  root.innerHTML = `<div role="tabpanel" id="p"><label><span>Balance</span><input value="1"></label>
    <label><span>Name</span><input value="a"></label></div>`;
  const before = snapshotFields(root);
  root.querySelector("input")!.value = "2";
  root
    .querySelector("div")!
    .insertAdjacentHTML("beforeend", `<label><span>Name</span><input value="b"></label>`);
  expect(markChanged(root, before, 1000)).toBe(2);
  const marked = root.querySelectorAll(`.${CHANGED_CLASS}`);
  expect([...marked].map((e) => e.textContent)).toEqual(["Balance", "Name"]);
  vi.advanceTimersByTime(1000);
  expect(root.querySelectorAll(`.${CHANGED_CLASS}`)).toHaveLength(0);
  vi.useRealTimers();
});

test("a chat edit that arrives while the plan is open updates the form and highlights it", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  window.location.hash = "#/plans/1?in=household";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  await screen.findByRole("form", { name: "Scenario", hidden: true });
  const d = server.plans.get(1)!.detail;
  d.draft = {
    scenario: { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "88000" } },
    base_version: 1,
    updated_at: "2026-12-24T00:00:00Z",
    rev: 5,
  };
  d.has_draft = true;
  d.draft_rev = 5;
  const events = FakeEventSource.last!;
  events.emit("draft.changed", change({ rev: 5, paths: ["spending.annual"] }));
  const field = await screen.findByDisplayValue("88000", {}, { timeout: 3000 });
  await waitFor(() => expect(field.closest("label")).toHaveClass(CHANGED_CLASS));
});
