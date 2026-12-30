import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import { saveChip } from "./SaveMenu";
import { suggestNote } from "./scenarioDiff";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openHistory, saveMenuButton } from "./testServer";

// UX input-screens slice I-S5: one save-state line, "Save as version N" with a menu (note, copy,
// undo, discard, export), editable version notes, Undo through the server's change log, one
// "Make a copy" name, `beforeunload` only while a change is not kept. Synthetic scenarios only.

const SOURCES = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test*.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const SPENDING = "Yearly spending (today's $)";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  // @ts-expect-error -- remove a phone stub again
  delete window.matchMedia;
});

function renderPage(onOpenPlan = vi.fn()) {
  legacyLanding();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} onOpenPlan={onOpenPlan} />
    </QueryClientProvider>,
  );
}

const chip = () => screen.getByTestId("save-chip");
const menuButton = saveMenuButton;
const edit = async (value: string) => {
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value } });
};
const posted = (server: ReturnType<typeof fakeServer>, end: string, method = "POST") =>
  server.fetchMock.mock.calls.filter(
    ([u, init]) => String(u).endsWith(end) && (init as RequestInit | undefined)?.method === method,
  );

test("one save-state line: all saved, and Save names the version it makes", async () => {
  fakeServer().addPlan("Our plan");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  expect(chip()).toHaveTextContent("All saved · version 1");
  expect(chip()).toHaveAttribute("role", "status");
  const save = screen.getByRole("button", { name: "Save as version 2" });
  expect(save).toBeDisabled();
  // Not repeated in the fixed header.
  const header = screen.getByRole("region", { name: "Plan overview" });
  expect(within(header).queryByText(/Saved|Unsaved changes/)).toBeNull();
});

test("an edit is kept on the server and the line says so; reopening shows no banner", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const page = renderPage();
  await edit("77000");
  expect(chip()).toHaveTextContent("Keeping your changes…");
  await waitFor(() => expect(chip()).toHaveTextContent("Changes kept — not yet a version"));
  expect(screen.getByRole("button", { name: "Save as version 2" })).toBeEnabled();
  page.unmount();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  expect(chip()).toHaveTextContent("Changes kept — not yet a version");
  expect(screen.queryByText(/Reopened/)).toBeNull();
});

test("Add a note… suggests one from what changed, and the version is saved with it", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await edit("77000");
  fireEvent.click(menuButton("Add a note…"));
  const box = screen.getByLabelText("Note for version 2");
  expect(box).toHaveValue(`Spending › Yearly spending ${Number(SAMPLE.spending.annual)} → 77000`);
  fireEvent.change(box, { target: { value: "leaner budget" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  await waitFor(() => expect(chip()).toHaveTextContent("All saved · version 2"));
  expect(server.plans.get(1)!.detail.versions[1].note).toBe("leaner budget");
});

test("Undo last change goes through the server's log; Ctrl+Z does too, outside a box", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await edit("77000");
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).not.toBeNull());
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "70000" } });
  // Undo while the second change waits out its delay: it is written first, then undone.
  fireEvent.click(menuButton("Undo last change"));
  await waitFor(() =>
    expect(screen.getByLabelText(SPENDING, { selector: "input" })).toHaveValue(77000),
  );
  expect(server.plans.get(1)!.detail.draft?.scenario.spending.annual).toBe("77000");

  // Ctrl+Z inside a text box is the browser's own undo: no request.
  const before = posted(server, "/undo").length;
  fireEvent.keyDown(screen.getByLabelText(SPENDING), { key: "z", ctrlKey: true });
  expect(posted(server, "/undo")).toHaveLength(before);
  fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  await waitFor(() =>
    expect(screen.getByLabelText(SPENDING, { selector: "input" })).toHaveValue(
      Number(SAMPLE.spending.annual),
    ),
  );
  expect(chip()).toHaveTextContent("All saved · version 1");
  // Nothing left: said plainly.
  fireEvent.click(menuButton("Undo last change"));
  expect(await screen.findByText("Nothing to undo since the last saved version.")).toBeVisible();
});

test("Discard is in the menu, asks first, and Undo brings the changes back", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await edit("77000");
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).not.toBeNull());
  const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(menuButton("Discard changes since version 1…"));
  expect(ask.mock.calls[0][0]).toMatch(/Discard your changes since version 1/);
  await waitFor(() => expect(chip()).toHaveTextContent("All saved · version 1"));
  fireEvent.click(menuButton("Undo last change"));
  await waitFor(() =>
    expect(screen.getByLabelText(SPENDING, { selector: "input" })).toHaveValue(77000),
  );
  expect(chip()).toHaveTextContent("Changes kept — not yet a version");
});

test("a failed draft write says it is retrying, and only then does leaving ask", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const fake = server.fetchMock.getMockImplementation()!;
  let fail = true;
  server.fetchMock.mockImplementation(async (input, init) =>
    fail && String(input).endsWith("/draft") && init?.method === "PUT"
      ? new Response(JSON.stringify({ detail: "database is locked" }), { status: 503 })
      : fake(input, init),
  );
  const leave = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  expect(leave()).toBe(false); // nothing unsaved
  await edit("77000");
  expect(leave()).toBe(true); // still inside the delay
  await waitFor(() =>
    expect(chip()).toHaveTextContent("Couldn't keep your last change — retrying"),
  );
  expect(leave()).toBe(true);
  fail = false;
  await waitFor(() => expect(chip()).toHaveTextContent("Changes kept — not yet a version"), {
    timeout: 7000,
  });
  // Kept on the server: it reopens next time, so leaving does not ask.
  expect(leave()).toBe(false);
}, 10000);

test("Make a copy: a labelled name box, and what happens to the unsaved changes", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const onOpenPlan = vi.fn();
  renderPage(onOpenPlan);
  await edit("77000");
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).not.toBeNull());
  fireEvent.click(menuButton("Make a copy of these inputs as a new plan"));
  const form = screen.getByRole("group", { name: "Make a copy" });
  // A visible label, not only an aria-label.
  expect(within(form).getByText("Name of the new plan").tagName).toBe("SPAN");
  expect(within(form).getByLabelText("Name of the new plan")).toHaveValue("Copy of Our plan");
  expect(form).toHaveTextContent(
    "Your unsaved changes go into the copy; this plan keeps them too.",
  );
  fireEvent.click(within(form).getByLabelText("Discard them from this plan"));
  fireEvent.click(within(form).getByRole("button", { name: "Create copy" }));
  await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(2));
  expect(server.plans.get(2)!.scenarios.get(1)!.spending.annual).toBe("77000");
  expect(server.plans.get(1)!.detail.draft).toBeNull();
});

test("Enter in the Make a copy name box never saves a version", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await edit("77000");
  fireEvent.click(menuButton("Make a copy of these inputs as a new plan"));
  const box = within(screen.getByRole("group", { name: "Make a copy" })).getByLabelText(
    "Name of the new plan",
  );
  // The box sits inside the Save form, so an Enter the box lets through submits that form (and
  // saves). It must be taken whether or not a copy can start: empty name, or one already running.
  fireEvent.change(box, { target: { value: "  " } });
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
  fireEvent.change(box, { target: { value: "Second" } });
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
  expect(posted(server, "/versions")).toHaveLength(0);
});

test("edits typed while a Save is in flight are kept as the next unsaved changes", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const real = server.fetchMock.getMockImplementation()!;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  server.fetchMock.mockImplementation(async (input, init) => {
    if (String(input).endsWith("/versions") && init?.method === "POST") await gate;
    return real(input, init);
  });
  renderPage();
  await edit("77000");
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).not.toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Save as version 2" }));
  await waitFor(() => expect(posted(server, "/versions")).toHaveLength(1));
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "88000" } });
  release();
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  // Version 2 holds what was saved; what was typed afterwards is kept on top of it.
  expect(server.plans.get(1)!.scenarios.get(2)!.spending.annual).toBe("77000");
  await waitFor(() => expect(server.plans.get(1)!.detail.draft?.base_version).toBe(2));
  expect(server.plans.get(1)!.detail.draft!.scenario.spending.annual).toBe("88000");
  await waitFor(() => expect(screen.getByLabelText(SPENDING)).toHaveValue(88000));
  expect(chip()).toHaveTextContent("Changes kept — not yet a version");
});

test("Export with unsaved changes asks to save first", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderPage();
  await edit("77000");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(menuButton("Export a backup file"));
  expect(ask.mock.calls[0][0]).toBe(
    "Save as version 2 first, then export? The backup file holds saved versions only.",
  );
  expect(click).not.toHaveBeenCalled();
  ask.mockReturnValue(true);
  fireEvent.click(menuButton("Export a backup file"));
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  expect(server.plans.get(1)!.detail.versions).toHaveLength(2);
  expect((click.mock.contexts[0] as HTMLAnchorElement).getAttribute("href")).toBe(
    "/api/plans/1/export",
  );
});

test("Export without changes downloads at once", async () => {
  fakeServer().addPlan("Our plan");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const ask = vi.spyOn(window, "confirm");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.click(menuButton("Export a backup file"));
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  expect(ask).not.toHaveBeenCalled();
});

test("History: a note can be added or edited later; the viewed row has no Open", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  server.saveVersion(1, { ...SAMPLE, name: "Second try" }, "first idea");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  openHistory();
  const table = await screen.findByRole("table", { name: "Versions" });
  expect(within(table).queryByRole("button", { name: "Open this version (2)" })).toBeNull();
  expect(within(table).getByRole("button", { name: "Open this version (1)" })).toBeVisible();
  fireEvent.click(within(table).getByRole("button", { name: "Edit the note of version 2" }));
  const box = within(table).getByLabelText("Note of version 2");
  expect(box).toHaveValue("first idea");
  fireEvent.change(box, { target: { value: "second idea" } });
  fireEvent.click(within(table).getByRole("button", { name: "Save note" }));
  await waitFor(() => expect(within(table).getByText(/second idea/)).toBeInTheDocument());
  expect(posted(server, "/versions/2", "PATCH")).toHaveLength(1);
  expect(server.plans.get(1)!.detail.versions[1].note).toBe("second idea");
  expect(within(table).getByRole("button", { name: "Add a note of version 1" })).toBeVisible();
});

test("phone: a bar at the bottom keeps the save state and Save in reach", async () => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
  await edit("77000");
  const bar = screen.getByRole("region", { name: "Unsaved changes" });
  await waitFor(() => expect(bar).toHaveTextContent("Changes kept"));
  fireEvent.click(within(bar).getByRole("button", { name: "Save version 2" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.versions).toHaveLength(2));
});

test("the copy action has one name: the old words are gone", () => {
  const old = /Save as new plan|Try a what-if|Start a new plan from this version|label="Duplicate"/;
  const offenders = Object.entries(SOURCES)
    .filter(([, src]) => old.test(src))
    .map(([path]) => path);
  expect(offenders).toEqual([]);
});

test("saveChip and suggestNote", () => {
  const base = { dirty: false, writing: false, failed: false, retrying: false };
  expect(saveChip({ ...base, viewing: 1, latest: 3 }).text).toBe("Viewing version 1 · latest is 3");
  expect(saveChip({ ...base, failed: true, viewing: 1, latest: 1 }).text).toBe(
    "Couldn't keep your last change — see the message below",
  );
  const next = { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "1" }, name: "Other" };
  expect(suggestNote(SAMPLE, next)).toMatch(
    /^Scenario name .+ → Other; Spending › Yearly spending/,
  );
  expect(suggestNote(SAMPLE, SAMPLE)).toBe("");
});
