import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import PlansPage from "./PlansPage";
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
    .getByRole("button", { name })
    .closest("tr")!;

test("lists plans and opens one", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  server.addPlan("Early retirement");
  const onOpen = renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Early retirement" }));
  expect(onOpen).toHaveBeenCalledWith(2);
  expect(rowFor("Baseline")).toHaveTextContent("1"); // latest version
});

test("new plan from sample saves the sample as version 1 and opens it", async () => {
  const server = fakeServer();
  const onOpen = renderPage();
  fireEvent.click(await screen.findByRole("button", { name: /open a sample plan/i }));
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

  fireEvent.click(within(rowFor("Old name")).getByRole("button", { name: "Rename" }));
  const input = screen.getByLabelText("New name for Old name");
  fireEvent.change(input, { target: { value: "New name" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(await screen.findByRole("button", { name: "New name" })).toBeInTheDocument();
  expect(server.plans.get(1)!.detail.name).toBe("New name");

  fireEvent.click(within(rowFor("New name")).getByRole("button", { name: "Archive" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "New name" })).toBeNull());
  fireEvent.click(screen.getByLabelText("Show archived"));
  expect(await screen.findByRole("button", { name: "New name" })).toBeInTheDocument();
  expect(rowFor("New name")).toHaveTextContent("archived");

  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
  fireEvent.click(within(rowFor("Keep")).getByRole("button", { name: "Delete" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Delete "Keep"'));
  expect(server.plans.has(2)).toBe(true);

  confirm.mockReturnValueOnce(true);
  fireEvent.click(within(rowFor("Keep")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Keep" })).toBeNull());
  expect(server.plans.has(2)).toBe(false);
});

test("export links download from the server; import creates a new plan", async () => {
  const server = fakeServer();
  server.addPlan("Mine");
  const onOpen = renderPage();
  await screen.findByRole("table", { name: "Plans" });
  expect(within(rowFor("Mine")).getByRole("link", { name: "Export" })).toHaveAttribute(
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
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(2));
  expect(server.plans.get(2)!.detail.name).toBe("Imported");
  expect(server.plans.get(1)!.detail.name).toBe("Mine"); // never overwritten
});

test("guided is the primary action; sample and import are secondary", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  expect(screen.getByRole("link", { name: "New plan (guided)" })).not.toHaveClass("secondary");
  expect(screen.getByRole("button", { name: "New plan from sample" })).toHaveClass("secondary");
  expect(screen.getByText("Import plan (JSON)").closest("label")).toHaveClass("secondary");
});

test("a bad import file shows the reason", async () => {
  fakeServer();
  renderPage();
  await screen.findByRole("heading", { name: /build your first retirement plan/i });
  const notJson = new File(["{oops"], "x.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Import plan file"), { target: { files: [notJson] } });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Import failed: That file is not valid JSON.",
  );

  const wrong = new File([JSON.stringify({ hello: 1 })], "y.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText("Import plan file"), { target: { files: [wrong] } });
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("format: not a plan export"),
  );
});
