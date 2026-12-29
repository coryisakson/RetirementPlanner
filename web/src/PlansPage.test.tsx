import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import PlansPage from "./PlansPage";
import css from "./styles.css?raw";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.restoreAllMocks());

function renderPage(onOpen = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PlansPage onOpen={onOpen} />
    </QueryClientProvider>,
  );
  return onOpen;
}

const rowFor = (name: string) =>
  within(screen.getByRole("table", { name: "Plans" }))
    .getByRole("link", { name })
    .closest("tr")!;

const openMenu = (name: string) => {
  const row = rowFor(name);
  fireEvent.click(within(row).getByText("More"));
  return row;
};

test("lists plans and opens one", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  server.addPlan("Early retirement");
  const onOpen = renderPage();
  fireEvent.click(await screen.findByRole("link", { name: "Early retirement" }));
  expect(onOpen).toHaveBeenCalledWith(2);
  expect(screen.getByRole("link", { name: "Baseline" })).toHaveAttribute("href", "#/plans/1");
});

test("new plan from sample saves the sample as version 1 and opens it", async () => {
  const server = fakeServer();
  const onOpen = renderPage();
  fireEvent.click(await screen.findByRole("button", { name: /explore with a sample household/i }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(1));
  expect(server.plans.get(1)!.detail.name).toBe(SAMPLE.name);
  expect(server.plans.get(1)!.scenarios.get(1)).toEqual(SAMPLE);
});

test("shows the empty state instead of the actions row when there are no plans", async () => {
  fakeServer();
  renderPage();
  expect(
    await screen.findByRole("heading", { name: /build your first retirement plan/i }),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("New plan name")).toBeNull();
  expect(screen.queryByText(/no plans yet/i)).toBeNull();
});

test("rename, archive and delete with confirmation", async () => {
  const server = fakeServer();
  server.addPlan("Old name");
  server.addPlan("Keep");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });

  fireEvent.click(within(openMenu("Old name")).getByRole("button", { name: "Rename" }));
  const input = screen.getByLabelText("New name for Old name");
  fireEvent.change(input, { target: { value: "New name" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(await screen.findByRole("link", { name: "New name" })).toBeInTheDocument();
  expect(server.plans.get(1)!.detail.name).toBe("New name");

  const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(true);
  fireEvent.click(within(openMenu("New name")).getByRole("button", { name: "Archive" }));
  expect(ask).toHaveBeenCalledWith(expect.stringContaining('Archive "New name"'));
  ask.mockRestore();
  await waitFor(() => expect(screen.queryByRole("link", { name: "New name" })).toBeNull());
  fireEvent.click(screen.getByLabelText("Show archived"));
  expect(await screen.findByRole("link", { name: "New name" })).toBeInTheDocument();
  expect(rowFor("New name")).toHaveTextContent("Archived");

  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
  fireEvent.click(within(openMenu("Keep")).getByRole("button", { name: "Delete" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Delete "Keep"'));
  expect(server.plans.has(2)).toBe(true);

  confirm.mockReturnValueOnce(true);
  fireEvent.click(within(openMenu("Keep")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Keep" })).toBeNull());
  expect(server.plans.has(2)).toBe(false);
});

test("export links download from the server; import creates a new plan", async () => {
  const server = fakeServer();
  server.addPlan("Mine");
  const onOpen = renderPage();
  await screen.findByRole("table", { name: "Plans" });
  expect(within(openMenu("Mine")).getByRole("link", { name: "Export" })).toHaveAttribute(
    "href",
    "/api/plans/1/export",
  );

  const exported = {
    format: "retirement-planner.plan",
    export_version: 1,
    plan: { name: "Imported" },
    versions: [
      { number: 1, schema_version: 1, created_at: "2026-01-01T00:00:00Z", scenario: SAMPLE },
    ],
  };
  const file = new File([JSON.stringify(exported)], "plan.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Import plan file"), { target: { files: [file] } });
  // A preview comes first; nothing is created until it is confirmed.
  const preview = await screen.findByRole("region", { name: "Plan file preview" });
  expect(preview).toHaveTextContent("1 version");
  expect(server.plans.has(2)).toBe(false);
  fireEvent.click(within(preview).getByRole("button", { name: "Import as a new plan" }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(2));
  expect(server.plans.get(2)!.detail.name).toBe("Imported");
  expect(server.plans.get(1)!.detail.name).toBe("Mine"); // never overwritten
});

test("with plans, creation is secondary and sample/import sit under Other ways to start", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  // Phase 1: Continue is the one primary control; guided, sample and import are all secondary.
  expect(screen.getByRole("link", { name: "New plan (guided)" })).toHaveClass("secondary");
  expect(screen.getByRole("link", { name: "New plan (guided)" })).toHaveAttribute("href", "#/new");
  expect(screen.getByRole("button", { name: "New plan from sample" })).toHaveClass("secondary");
  expect(screen.getByText("Open a plan file").closest("label")).toHaveClass("secondary");
});

test("a bad import file shows the reason", async () => {
  const server = fakeServer();
  renderPage();
  await screen.findByRole("heading", { name: /build your first retirement plan/i });
  const notJson = new File(["{oops"], "x.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Import plan file"), { target: { files: [notJson] } });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This isn't a plan file. Choose a file you exported from Retirement & Tax Planner (.json).",
  );

  const wrong = new File([JSON.stringify({ hello: 1 })], "y.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Import plan file"), { target: { files: [wrong] } });
  // The server's refusal reads the same, never as its path ("format: not a plan export").
  await waitFor(() =>
    expect(
      server.fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/api/plans/import")),
    ).toHaveLength(1),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/^This isn't a plan file/);
  expect(screen.getByRole("alert")).not.toHaveTextContent("format");
});

test("cancelling the import preview creates nothing", async () => {
  const server = fakeServer();
  server.addPlan("Mine");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  const scenario = { taxpayer: { birth_date: "1970-05-01", retirement_date: "2032-06-01" } };
  const exported = {
    format: "retirement-planner.plan",
    export_version: 1,
    exported_at: "2026-12-28T12:00:00Z",
    plan: { name: "Other" },
    versions: [
      { number: 1, schema_version: 1, scenario },
      { number: 2, schema_version: 1, scenario },
    ],
  };
  const file = new File([JSON.stringify(exported)], "p.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Import plan file"), { target: { files: [file] } });
  const preview = await screen.findByRole("region", { name: "Plan file preview" });
  expect(preview).toHaveTextContent("Retire at 62 · 2 versions · exported Dec 28, 2026");
  fireEvent.click(within(preview).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("region", { name: "Plan file preview" })).toBeNull();
  expect(server.plans.has(2)).toBe(false);
});

test("each row shows Make a copy and groups the other actions under a More menu", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  const onOpen = renderPage();
  await screen.findByRole("table", { name: "Plans" });
  const row = rowFor("Baseline");
  const menu = row.querySelector("details")!;
  expect(within(row).getByText("More").tagName).toBe("SUMMARY");
  expect(menu).not.toHaveAttribute("open");
  for (const name of ["Rename", "Archive", "Delete"]) {
    expect(menu).toContainElement(within(row).getByRole("button", { name }));
  }
  expect(menu).toContainElement(within(row).getByRole("link", { name: "Export" }));
  const dup = within(row).getByRole("button", { name: "Make a copy of Baseline" });
  expect(dup).toHaveTextContent("Make a copy");
  expect(menu).not.toContainElement(dup);
  expect(within(row).queryByRole("button", { name: /^Open/ })).toBeNull();
  fireEvent.click(within(row).getByRole("link", { name: "Baseline" }));
  expect(onOpen).toHaveBeenCalledWith(1);
});

test("the More menu closes after an action and on Escape", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  const menu = openMenu("Baseline").querySelector("details")!;
  expect(menu).toHaveAttribute("open");
  fireEvent.keyDown(within(menu).getByRole("button", { name: "Rename" }), { key: "Escape" });
  expect(menu).not.toHaveAttribute("open");

  fireEvent.click(within(menu).getByText("More"));
  fireEvent.click(within(menu).getByRole("button", { name: "Rename" }));
  expect(menu).not.toHaveAttribute("open");
  expect(screen.getByLabelText("New name for Baseline")).toBeInTheDocument();
});

test("the More menu closes on an outside click, and the Make a copy name form opens in the row", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  const menu = openMenu("Baseline").querySelector("details")!;
  const list = menu.querySelector<HTMLElement>(".row-menu-items")!;
  // Positioned from the button rect (fixed), never left hidden once open.
  expect(list.style.visibility).toBe("");
  expect(list.style.top).not.toBe("");

  fireEvent.mouseDown(document.body);
  expect(menu).not.toHaveAttribute("open");

  // Make a copy is a visible row button; its name form opens in the row.
  const row = rowFor("Baseline");
  fireEvent.click(within(row).getByRole("button", { name: "Make a copy of Baseline" }));
  expect(within(row).getByLabelText("Name of the new plan")).toHaveValue("Copy of Baseline");
});

test("the More button toggles the menu", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  const menu = openMenu("Baseline").querySelector("details")!;
  fireEvent.click(within(menu).getByText("More"));
  expect(menu).not.toHaveAttribute("open");
});

test("phone card layout keeps table semantics and labels every cell", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  const table = await screen.findByRole("table", { name: "Plans" });
  // display: block on table parts drops their roles in some browsers, so the roles are explicit.
  for (const el of table.querySelectorAll("thead, tbody, tr, th, td")) {
    expect(el.getAttribute("role"), el.outerHTML.slice(0, 40)).toBeTruthy();
  }
  expect(table).toHaveAttribute("role", "table");
  const row = rowFor("Baseline");
  expect(within(row).getByRole("rowheader")).toHaveTextContent("Baseline");
  expect(
    within(row)
      .getAllByRole("cell")
      .map((c) => c.getAttribute("data-label")),
  ).toEqual(["Last saved", "Status", "Actions"]);
  expect(within(row).getByRole("button", { name: "Make a copy of Baseline" })).toBeVisible();
  // The cards live in the phone block, after the base .plans rules.
  const phone = css.indexOf(".plans-table thead");
  expect(phone).toBeGreaterThan(css.indexOf(".plans .row-actions {"));
  expect(css.slice(css.lastIndexOf("@media", phone), phone)).toMatch(/max-width: 640px/);
});
