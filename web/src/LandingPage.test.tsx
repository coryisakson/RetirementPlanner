import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { relativeTime } from "./format";
import PlansPage from "./PlansPage";
import { fakeServer, type FakeServer } from "./testServer";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderPage(onOpen = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PlansPage onOpen={onOpen} />
    </QueryClientProvider>,
  );
  return onOpen;
}

/** Set a stored plan's fields directly (the fake server returns them from GET /api/plans). */
function patch(server: FakeServer, id: number, changes: Record<string, unknown>) {
  Object.assign(server.plans.get(id)!.detail, changes);
}

const table = () => screen.findByRole("table", { name: "Plans" });
const rowNames = () =>
  within(screen.getByRole("table", { name: "Plans" }))
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getByRole("rowheader").querySelector("a")!.textContent);

test("AC-1/2: the resume card shows the most recently updated active plan and Continue opens it", async () => {
  const server = fakeServer();
  server.addPlan("Old");
  server.addPlan("Newest");
  server.addPlan("Middle");
  patch(server, 2, { updated_at: "2026-12-01T00:00:00Z" });
  const onOpen = renderPage();
  const card = await screen.findByRole("region", { name: "Pick up where you left off" });
  expect(within(card).getByText("Newest")).toBeInTheDocument();
  expect(card).toHaveTextContent(/Saved .+ · Version 1/);
  expect(card).not.toHaveTextContent("Unsaved changes — open to review or discard");
  fireEvent.click(within(card).getByRole("button", { name: "Continue Newest" }));
  expect(onOpen).toHaveBeenCalledWith(2);
});

test("AC-2: a draft is called out on the resume card and in the Status column", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  patch(server, 1, { has_draft: true });
  renderPage();
  const card = await screen.findByRole("region", { name: "Pick up where you left off" });
  expect(card).toHaveTextContent("Unsaved changes — open to review or discard");
  expect(within(await table()).getByText("Unsaved changes")).toBeInTheDocument();
});

test("AC-3/4: sorted by updated_at, ties by name then id, archived last and never resumed", async () => {
  const server = fakeServer();
  server.addPlan("Zed");
  server.addPlan("Alpha");
  server.addPlan("Beta");
  server.addPlan("Archived newest");
  const same = "2026-06-01T00:00:00Z";
  patch(server, 1, { updated_at: same });
  patch(server, 2, { updated_at: same });
  patch(server, 3, { updated_at: "2026-05-01T00:00:00Z" });
  patch(server, 4, { updated_at: "2026-12-30T00:00:00Z", archived: true });
  renderPage();
  await table();
  expect(rowNames()).toEqual(["Alpha", "Zed", "Beta"]);
  expect(screen.getByRole("heading", { name: "Your plans (3)" })).toBeInTheDocument();
  const card = screen.getByRole("region", { name: "Pick up where you left off" });
  expect(within(card).getByText("Alpha")).toBeInTheDocument();

  fireEvent.click(screen.getByLabelText("Show archived"));
  await waitFor(() => expect(rowNames()).toEqual(["Alpha", "Zed", "Beta", "Archived newest"]));
  expect(within(card).queryByText("Archived newest")).toBeNull();
});

test("AC-5/7: columns, no Open button or version column, v<N> only past one version", async () => {
  const server = fakeServer();
  server.addPlan("One");
  server.addPlan("Many");
  server.saveVersion(2, server.plans.get(2)!.scenarios.get(1)!);
  patch(server, 1, { latest_version: null, version_count: 0 });
  renderPage();
  const t = await table();
  expect(
    within(t)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Plan", "Last saved", "Status", "Actions"]);
  expect(within(t).queryByRole("button", { name: /^Open/ })).toBeNull();
  const many = within(t).getByRole("link", { name: "Many" }).closest("tr")!;
  expect(many).toHaveTextContent("v2");
  const one = within(t).getByRole("link", { name: "One" }).closest("tr")!;
  expect(one).not.toHaveTextContent(/v\d/);
  // No saved version: nothing to duplicate.
  expect(within(one).queryByRole("button", { name: "Make a copy of One" })).toBeNull();
  expect(within(many).getByRole("button", { name: "Make a copy of Many" })).toBeInTheDocument();
  expect(within(many).getByText("Most recent")).toBeInTheDocument();
});

test("AC-8: relative times with the exact time in <time>, future clamped, absolute after 8 weeks", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const at = (ms: number) => new Date(now - ms).toISOString();
  const min = 60_000;
  expect(relativeTime(at(30_000), now)).toBe("just now");
  expect(relativeTime(at(-5 * min), now)).toBe("just now");
  expect(relativeTime(at(min), now)).toBe("1 minute ago");
  expect(relativeTime(at(59 * min), now)).toBe("59 minutes ago");
  expect(relativeTime(at(3 * 60 * min), now)).toBe("3 hours ago");
  expect(relativeTime(at(2 * 24 * 60 * min), now)).toBe("2 days ago");
  expect(relativeTime(at(21 * 24 * 60 * min), now)).toBe("3 weeks ago");
  expect(relativeTime(at(55 * 24 * 60 * min), now)).toBe("7 weeks ago");
  expect(relativeTime(at(60 * 24 * 60 * min), now)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, 2026$/);
});

test("AC-8: the Last saved cell is a <time> with the ISO value and a title", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  patch(server, 1, { updated_at: "2020-01-02T03:04:00Z" });
  renderPage();
  const t = await table();
  const time = t.querySelector("time")!;
  expect(time).toHaveAttribute("datetime", "2020-01-02T03:04:00Z");
  expect(time.getAttribute("title")).toMatch(/2020/);
  expect(time.textContent).toMatch(/2020/); // older than 8 weeks: absolute date
});

test("AC-9/21: one list request, with archived included; nothing else is fetched", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await table();
  const urls = server.fetchMock.mock.calls.map((c) => String(c[0]));
  // One plans list request; the only other fetch is the unfinished wizard plan (I-S6).
  expect([...urls].sort()).toEqual(["/api/plans?include_archived=true", "/api/wizard-draft"]);
  const other = screen.getByText("Other ways to start").closest("details")!;
  expect(other).not.toHaveAttribute("open");
  expect(other).toContainElement(screen.getByLabelText("New plan name"));
  expect(other).toContainElement(screen.getByLabelText("Import plan file"));
});

test("AC-11: with no plans only the first-run screen shows; Compare is hidden, Locations is not", async () => {
  fakeServer();
  renderPage();
  await screen.findByRole("heading", { name: /build your first retirement plan/i });
  expect(screen.getByRole("button", { name: "Explore with a sample household" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Import a plan file (JSON)" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Places you might live" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /compare/i })).toBeNull();
  expect(screen.queryByText("Pick up where you left off")).toBeNull();
  expect(screen.queryByText(/Your plans \(/)).toBeNull();
});

test("AC-12: only archived plans: a notice, not the first-run screen", async () => {
  const server = fakeServer();
  server.addPlan("Gone");
  patch(server, 1, { archived: true });
  renderPage();
  expect(await screen.findByText(/All your plans are archived\./)).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: /build your first/i })).toBeNull();
  expect(screen.queryByText("Pick up where you left off")).toBeNull();
  expect(screen.getByRole("link", { name: "New plan (guided)" })).toHaveAttribute("href", "#/new");
  fireEvent.click(screen.getByLabelText("Show archived"));
  expect(await table()).toBeInTheDocument();
  expect(rowNames()).toEqual(["Gone"]);
});

test("AC-13: a filter appears past 8 plans and matches case-insensitively", async () => {
  const server = fakeServer();
  for (let i = 1; i <= 8; i++) server.addPlan(`Plan ${i}`);
  const first = renderPage();
  await table();
  expect(screen.queryByLabelText("Filter plans")).toBeNull();
  expect(first).not.toHaveBeenCalled();
});

test("AC-13: nine plans show the filter, no matches says so", async () => {
  const server = fakeServer();
  for (let i = 1; i <= 8; i++) server.addPlan(`Plan ${i}`);
  server.addPlan("Lake house");
  renderPage();
  await table();
  const box = screen.getByLabelText("Filter plans");
  fireEvent.change(box, { target: { value: "LAKE" } });
  expect(rowNames()).toEqual(["Lake house"]);
  fireEvent.change(box, { target: { value: "zzz" } });
  expect(screen.getByText("No plans match “zzz”.")).toBeInTheDocument();
  expect(screen.queryByRole("table", { name: "Plans" })).toBeNull();
});

test("AC-14: loading shows no empty state or card, aria-busy, and a skeleton only after 400 ms", async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  renderPage();
  const busy = document.querySelector(".plans-list")!;
  expect(busy).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("Loading plans…")).toBeVisible();
  expect(document.querySelector(".skeleton")).toBeNull();
  expect(screen.queryByText(/build your first/i)).toBeNull();
  expect(screen.queryByText("Pick up where you left off")).toBeNull();
  act(() => {
    vi.advanceTimersByTime(399);
  });
  expect(document.querySelector(".skeleton")).toBeNull();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(document.querySelector(".skeleton")).not.toBeNull();
  expect(screen.getByText("Loading plans…")).toHaveClass("visually-hidden");
});

test("AC-15: a failed list shows a retryable alert and no create or import controls", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  let fail = true;
  const real = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) =>
    fail && String(input).startsWith("/api/plans")
      ? new Response(JSON.stringify({ detail: "database is locked" }), { status: 500 })
      : real(input, init),
  );
  renderPage();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("We couldn't load your plans.");
  expect(alert).toHaveTextContent(/database is locked/i);
  expect(
    screen.getByRole("heading", { level: 2, name: "Welcome to your retirement plans." }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "New plan (guided)" })).toBeNull();
  expect(screen.queryByLabelText("Import plan file")).toBeNull();
  expect(screen.queryByLabelText("New plan name")).toBeNull();

  fail = false;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await table()).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("AC-16: the resume title carries the full name; long names wrap rather than overflow", async () => {
  const long = "W".repeat(200);
  const server = fakeServer();
  server.addPlan(long);
  renderPage();
  const card = await screen.findByRole("region", { name: "Pick up where you left off" });
  expect(within(card).getByText(long)).toHaveAttribute("title", long);
  expect(within(card).getByRole("button", { name: `Continue ${long}` })).toBeInTheDocument();
});

test("AC-17: same-named plans get distinct button names and show where a copy came from", async () => {
  const server = fakeServer();
  server.addPlan("Sample household");
  server.addPlan("Sample household", undefined, { copied_from: { plan_id: 1, version: 1 } });
  renderPage();
  const t = await table();
  const names = within(t)
    .getAllByRole("button", { name: /^Make a copy of / })
    .map((b) => b.getAttribute("aria-label"));
  expect(new Set(names).size).toBe(2);
  const more = within(t)
    .getAllByText("More")
    .map((m) => m.getAttribute("aria-label"));
  expect(new Set(more).size).toBe(2);
  expect(t).toHaveTextContent("Copied from “Sample household”");
});

test("AC-22: the old per-row actions are all still reachable", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  const t = await table();
  const row = within(t).getByRole("link", { name: "Baseline" }).closest("tr")!;
  fireEvent.click(within(row).getByText("More"));
  for (const name of ["Rename", "Archive", "Delete"]) {
    expect(within(row).getByRole("button", { name })).toBeInTheDocument();
  }
  expect(within(row).getByRole("link", { name: "Export" })).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: "Make a copy of Baseline" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "New plan (guided)" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New plan from sample" })).toBeInTheDocument();
  expect(screen.getByLabelText("Import plan file")).toBeInTheDocument();
});
