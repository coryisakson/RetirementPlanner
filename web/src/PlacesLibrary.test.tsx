// L-S6 (locations-ui.md §2.5–2.7): the Places library page, its JSON editor route and the
// "Use in my plan" round trip.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LocationEntry } from "./api";
import App from "./App";
import LocationsPage, { copyOf, freeId, libraryStatus } from "./LocationsPage";
import { parsePlacesHash } from "./placesRoute";
import { LOCATIONS, MCCALL, STUTTGART } from "./testFixtures";
import { fakeServer } from "./testServer";

beforeEach(() => {
  window.location.hash = "#/";
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** fetch stub: the library (with `extra` places) and a plan named "Retire at 62". */
function stub(extra: LocationEntry[] = []) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/locations" && method === "GET")
        return Promise.resolve(json([...LOCATIONS, ...extra]));
      if (url === "/api/locations" && method === "POST")
        return Promise.resolve(
          json({ profile: body, builtin: false, unverified: [], assumptions: [] }, 201),
        );
      if (url.startsWith("/api/locations/") && method === "DELETE")
        return Promise.resolve(new Response(null, { status: 204 }));
      if (url === "/api/plans/3") return Promise.resolve(json({ id: 3, name: "Retire at 62" }));
      return Promise.resolve(json({}, 404));
    }),
  );
  return calls;
}

function page(route: { plan: number | null; edit: string | null }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LocationsPage route={route} />
    </QueryClientProvider>,
  );
}

test("routes: #/places, ?plan= and the editor; the old #/locations is the same page", () => {
  expect(parsePlacesHash("#/places")).toEqual({ plan: null, edit: null });
  expect(parsePlacesHash("#/places?plan=3")).toEqual({ plan: 3, edit: null });
  expect(parsePlacesHash("#/places/de-stuttgart-copy/edit?plan=3")).toEqual({
    plan: 3,
    edit: "de-stuttgart-copy",
  });
  expect(parsePlacesHash("#/locations")).toEqual({ plan: null, edit: null });
  expect(parsePlacesHash("#/plans/3")).toBeNull();
});

test("ready places come first, then your places, then Can't find your place", async () => {
  stub();
  const { container } = page({ plan: null, edit: null });
  const ready = await screen.findByRole("region", { name: "Ready-made places" });
  const mine = screen.getByRole("region", { name: "Your places" });
  const help = screen.getByRole("region", { name: "Can't find your place?" });
  expect(ready.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mine.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(ready).getByRole("region", { name: "Sulmona, Italy" })).toBeTruthy();
  expect(within(mine).getByRole("region", { name: "Stuttgart (copy)" })).toBeTruthy();
  // The AI builder sits behind "Can't find your place?", not at the top.
  expect(within(help).getByRole("button", { name: "Ask an AI chat to draft it" })).toBeTruthy();
  expect(within(help).getByRole("link", { name: "Build one by hand (advanced)" })).toHaveAttribute(
    "href",
    "#/places/new/edit",
  );
  // Without a plan: no "Use in my plan", every button outline, back to All plans.
  expect(screen.queryByRole("link", { name: "Use in my plan" })).toBeNull();
  expect(
    container.querySelectorAll(".library-card button:not(.secondary):not(.danger)"),
  ).toHaveLength(0);
  expect(screen.getByRole("link", { name: "← All plans" })).toHaveAttribute("href", "#/");
  fireEvent.change(screen.getByLabelText("Search places"), { target: { value: "sulm" } });
  expect(within(ready).queryByRole("region", { name: "McCall, Idaho" })).toBeNull();
  expect(within(ready).getByRole("region", { name: "Sulmona, Italy" })).toBeTruthy();
});

test("counts in words: Ready, to fill in, to check", () => {
  expect(libraryStatus(LOCATIONS[0])).toBe("Ready ✓");
  expect(libraryStatus(LOCATIONS[1])).toBe("1 to fill in");
  // Stuttgart: one disputed value, and no Messbetrag for a home there.
  expect(libraryStatus(LOCATIONS[2])).toBe("1 to fill in · 1 to check");
  const ai: LocationEntry = {
    ...LOCATIONS[0],
    builtin: false,
    profile: {
      ...MCCALL,
      id: "us-id-boise",
      medicaid_expansion: { value: true, source: "Provided by AI chat (unverified): idaho.gov" },
    },
  };
  expect(libraryStatus(ai)).toBe("1 to check");
});

test("a disputed value says what the planner uses, as a percent", async () => {
  const leaf = {
    value: "0.017",
    source: "Provided by you, 2026-11-30",
    estimate: true,
    todo: "TODO(verify) the official table is banded (1.67%–3.33%)",
    cross_check_url: "official-source-table",
  };
  const entry: LocationEntry = {
    ...LOCATIONS[1],
    builtin: false,
    profile: {
      ...LOCATIONS[1].profile,
      id: "it-mine",
      name: "Mine",
      local_tax: { surcharges: [{ rate: leaf }] },
    } as LocationEntry["profile"],
    disputed: [
      {
        path: "local_tax.surcharges[0].rate",
        label: "Income tax surcharge rate (1)",
        todo: leaf.todo,
        kind: "rate",
      },
    ],
  };
  stub([entry]);
  page({ plan: null, edit: null });
  const card = await screen.findByRole("region", { name: "Mine" });
  const line = card.querySelector<HTMLElement>("ul.warn li")!;
  expect(line.textContent).toBe(
    "Income tax surcharge rate (1): Uses your estimate 1.7%. the official table is banded (1.67%–3.33%) Source ↗",
  );
  expect(within(line).getByRole("link", { name: "Source ↗" })).toHaveAttribute("target", "_blank");
});

test("opened from a plan: the back link names it and each card has one blue Use in my plan", async () => {
  stub();
  const { container } = page({ plan: 3, edit: null });
  expect(await screen.findByRole("link", { name: "← Back to “Retire at 62”" })).toHaveAttribute(
    "href",
    "#/plans/3?in=locations",
  );
  const cards = container.querySelectorAll(".library-card");
  expect(cards).toHaveLength(3);
  for (const card of cards) {
    const use = within(card as HTMLElement).getByRole("link", { name: "Use in my plan" });
    expect(use.getAttribute("href")).toMatch(/^#\/plans\/3\?in=locations&add_place=/);
    const solid = [
      ...card.querySelectorAll(".button.primary"),
      ...card.querySelectorAll("button:not(.secondary):not(.danger)"),
    ];
    expect(solid).toHaveLength(1);
  }
});

test("Delete sits behind ⋯ and asks first; plans keep their copy", async () => {
  const calls = stub();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  page({ plan: null, edit: null });
  const card = await screen.findByRole("region", { name: "Stuttgart (copy)" });
  expect(within(card).queryByRole("button", { name: "Delete" })).not.toBeVisible();
  fireEvent.click(within(card).getByLabelText("More actions for Stuttgart (copy), Germany"));
  fireEvent.click(within(card).getByRole("button", { name: "Delete" }));
  expect(confirm).toHaveBeenCalledWith(
    "Delete Stuttgart (copy), Germany? Plans that use it keep their own copy.",
  );
  expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  confirm.mockReturnValue(true);
  fireEvent.click(within(card).getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/locations/de-stuttgart-copy"),
  );
  expect(await screen.findByText(/deleted\. Plans that used it keep their own copy/)).toBeTruthy();
  // Ready-made places cannot be deleted.
  const ready = screen.getByRole("region", { name: "Ready-made places" });
  expect(within(ready).queryByLabelText(/More actions/)).toBeNull();
});

test("Make my copy picks a free id and never collides with an earlier copy", async () => {
  expect(freeId("x", [])).toBe("x");
  expect(freeId("x", ["x", "x-2"])).toBe("x-3");
  expect(copyOf(STUTTGART, ["de-stuttgart-copy-copy"])).toMatchObject({
    id: "de-stuttgart-copy-copy-2",
    name: "Stuttgart (copy) (copy 2)",
  });
  const second = { ...LOCATIONS[0], profile: { ...MCCALL, id: "us-id-mccall-copy" } };
  const calls = stub([{ ...second, builtin: false }]);
  page({ plan: 3, edit: null });
  const ready = await screen.findByRole("region", { name: "Ready-made places" });
  const mccall = within(ready).getByRole("region", { name: "McCall, Idaho" });
  fireEvent.click(within(mccall).getByRole("button", { name: "Make my copy" }));
  await waitFor(() =>
    expect(window.location.hash).toBe("#/places/us-id-mccall-copy-2/edit?plan=3"),
  );
  const post = calls.find((c) => c.method === "POST")!;
  expect(post.body).toMatchObject({ id: "us-id-mccall-copy-2", name: "McCall, Idaho (copy 2)" });
});

test("the JSON editor has its own route; leaving with unsaved text asks first", async () => {
  fakeServer();
  window.location.hash = "#/locations";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  // The old address opens the library at its new one.
  expect(await screen.findByRole("heading", { name: "Places library" })).toBeTruthy();
  expect(window.location.hash).toBe("#/places");
  const card = await screen.findByRole("region", { name: "Stuttgart (copy)" });
  fireEvent.click(within(card).getByRole("link", { name: "Edit" }));
  const box = (await screen.findByLabelText("Place JSON")) as HTMLTextAreaElement;
  expect(window.location.hash).toBe("#/places/de-stuttgart-copy/edit");
  // Unchanged: Back leaves without a question.
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  window.location.hash = "#/places";
  expect(await screen.findByRole("heading", { name: "Places library" })).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(
    within(await screen.findByRole("region", { name: "Stuttgart (copy)" })).getByRole("link", {
      name: "Edit",
    }),
  );
  fireEvent.change(await screen.findByLabelText("Place JSON"), {
    target: { value: `${box.value} ` },
  });
  // Changed: Back asks; "stay" keeps the editor and its address.
  window.location.hash = "#/places";
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(window.location.hash).toBe("#/places/de-stuttgart-copy/edit");
  expect(screen.getByLabelText("Place JSON")).toBeTruthy();
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("link", { name: "← Places library" }));
  expect(await screen.findByRole("heading", { name: "Places library" })).toBeTruthy();
});

test("Use in my plan adds the place to the plan and offers a move there", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  window.location.hash = "#/places?plan=1";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("link", { name: "← Back to “Baseline”" })).toBeTruthy();
  const card = await screen.findByRole("region", { name: "Sulmona, Italy" });
  const use = within(card).getByRole("link", { name: "Use in my plan" });
  window.location.hash = use.getAttribute("href")!;
  const toast = await screen.findByText(/Sulmona, Italy added\./);
  // The address no longer asks to add it (a reload adds nothing twice).
  expect(window.location.hash).toBe("#/plans/1?in=locations");
  const places = screen.getByRole("heading", { name: "Places in this plan" }).nextElementSibling!;
  expect(within(places as HTMLElement).getByText("Sulmona, Italy")).toBeTruthy();
  fireEvent.click(within(toast).getByRole("button", { name: "Add a move there" }));
  const sheet = await screen.findByRole("dialog", { name: "Add a move" });
  expect((within(sheet).getByLabelText("New move place") as HTMLSelectElement).value).toBe(
    "it-sulmona",
  );
});
