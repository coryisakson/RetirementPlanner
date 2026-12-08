import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import PlansPage from "./PlansPage";
import ProjectionPage from "./ProjectionPage";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openTab, type FakeServer } from "./testServer";
import type { Scenario } from "./api";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

// Fields the form does not render (yet) must ride along untouched: the copy is the raw JSON.
const HIDDEN = {
  hidden_marker: { keep: ["me", 1], nested: { label: "Kids' Roth IRAs (4 × IRA limit)" } },
};
const withHidden = (name: string, annual = "80000"): Scenario =>
  ({
    ...SAMPLE,
    name,
    spending: { ...SAMPLE.spending, annual },
    ...HIDDEN,
  }) as Scenario;

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function posts(server: FakeServer) {
  return server.fetchMock.mock.calls
    .filter(([u, init]) => String(u) === "/api/plans" && (init as RequestInit)?.method === "POST")
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

test("Plans list: Duplicate asks for a name, copies the latest version, opens the new plan", async () => {
  const server = fakeServer();
  server.addPlan("Old", withHidden("Old", "70000"));
  server.saveVersion(1, withHidden("Old", "95000"), "second");
  const onOpen = vi.fn();
  wrap(<PlansPage onOpen={onOpen} />);
  const row = (await screen.findByRole("button", { name: "Old" })).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: "Duplicate Old" }));
  const input = screen.getByLabelText("Name for the new plan");
  expect(input).toHaveValue("Copy of Old"); // default
  fireEvent.change(input, { target: { value: "Branch" } });
  fireEvent.click(screen.getByRole("button", { name: "Create copy" }));

  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(2));
  const [body] = posts(server);
  expect(body.name).toBe("Branch");
  expect(body.copied_from).toEqual({ plan_id: 1, version: 2 });
  expect(body.note).toBeUndefined();
  // Latest version (annual 95000), with only `name` changed.
  expect(body.scenario).toEqual({ ...withHidden("Old", "95000"), name: "Branch" });
  expect(server.plans.get(2)!.detail.versions).toHaveLength(1);
  expect(server.plans.get(1)!.detail.versions).toHaveLength(2);
});

test("Plans list: cancelling the name prompt creates nothing", async () => {
  const server = fakeServer();
  server.addPlan("Old");
  wrap(<PlansPage onOpen={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Duplicate Old" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(posts(server)).toHaveLength(0);
  expect(screen.queryByLabelText("Name for the new plan")).toBeNull();
});

test("editor: Save as new plan keeps unsaved edits and the note, leaves the original alone", async () => {
  const server = fakeServer();
  server.addPlan("Our plan", withHidden("Test couple"));
  const onOpenPlan = vi.fn();
  wrap(<ProjectionPage planId={1} onOpenPlan={onOpenPlan} />);
  const form = await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(within(form).getByLabelText("Annual spending (today's $)"), {
    target: { value: "91000" },
  });
  fireEvent.change(screen.getByLabelText("Version note"), { target: { value: "what if" } });
  fireEvent.click(screen.getByRole("button", { name: /Save as new plan/ }));
  expect(screen.getByLabelText("Name for the new plan")).toHaveValue("Copy of Our plan");
  fireEvent.click(screen.getByRole("button", { name: "Create copy" }));

  await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(2));
  const [body] = posts(server);
  expect(body.name).toBe("Copy of Our plan");
  expect(body.note).toBe("what if");
  expect(body.copied_from).toEqual({ plan_id: 1, version: 1 });
  expect(body.scenario.name).toBe("Copy of Our plan");
  expect(body.scenario.spending.annual).toBe("91000");
  expect(body.scenario.hidden_marker).toEqual(HIDDEN.hidden_marker);
  // One version on the new plan; the original got no new version and no draft write from this.
  expect(server.plans.get(2)!.detail.versions).toHaveLength(1);
  expect(server.plans.get(2)!.detail.versions[0].note).toBe("what if");
  expect(server.plans.get(1)!.detail.versions).toHaveLength(1);
  expect(server.plans.get(1)!.scenarios.get(1)!.spending.annual).toBe("80000");
});

test("version history: Copy to new plan uses that version's scenario", async () => {
  const server = fakeServer();
  server.addPlan("Our plan", withHidden("Baseline 2025", "60000"));
  server.saveVersion(1, withHidden("Newer", "99000"));
  const onOpenPlan = vi.fn();
  wrap(<ProjectionPage planId={1} onOpenPlan={onOpenPlan} />);
  await screen.findByRole("tab", { name: "Version history" });
  openTab("Version history");
  const table = await screen.findByRole("table", { name: "Versions" });
  fireEvent.click(within(table).getByRole("button", { name: "Copy version 1 to new plan" }));
  expect(screen.getByLabelText("Name for the new plan")).toHaveValue("Copy of Our plan (v1)");
  fireEvent.click(screen.getByRole("button", { name: "Create copy" }));

  await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(2));
  const [body] = posts(server);
  expect(body.copied_from).toEqual({ plan_id: 1, version: 1 });
  expect(body.scenario).toEqual({
    ...withHidden("Baseline 2025", "60000"),
    name: "Copy of Our plan (v1)",
  });
});

test("a copied plan shows where it came from", async () => {
  const server = fakeServer();
  server.addPlan("Source");
  server.addPlan("Copy of Source", SAMPLE, { copied_from: { plan_id: 1, version: 1 } });
  const onOpenPlan = vi.fn();
  wrap(<ProjectionPage planId={2} onOpenPlan={onOpenPlan} />);
  const line = await screen.findByText(/Copied from/);
  expect(line).toHaveTextContent("Copied from Source v1");
  fireEvent.click(within(line).getByRole("button", { name: "Source" }));
  expect(onOpenPlan).toHaveBeenCalledWith(1);
});
