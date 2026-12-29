import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { CheckReport, LocationProfile } from "./api";
import { placeRequest } from "./AddPlacePanel";
import LocationsPage from "./LocationsPage";
import { LOCATIONS } from "./testFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.location.hash = "#/";
});

const KIT = {
  schema: { type: "object", title: "synthetic schema" },
  example: {},
  prompt: "PROMPT TEXT for Boise, Idaho",
};

const PROFILE: LocationProfile = {
  id: "us-id-boise",
  name: "Boise, Idaho",
  country: "US",
  currency: "USD",
  us_resident: true,
  fpl_area: "contiguous_48_and_dc",
  medicaid_expansion: { value: null, todo: "TODO(verify) Medicaid expansion status not given" },
  local_tax: null,
  health: {
    kind: "us_cliffs",
    minimum_annual: { value: "1200", source: "Provided by AI chat (unverified): x" },
  },
} as LocationProfile;

const REPORT: CheckReport = {
  ok: true,
  profile: PROFILE,
  repairs: [
    {
      path: "medicaid_expansion",
      label: "Medicaid expansion status",
      message: "Medicaid expansion status was missing: set to unknown.",
    },
  ],
  unresolved: [
    {
      path: "medicaid_expansion",
      label: "Medicaid expansion status",
      affects: "Medicaid expansion status: blocks only the runs that need it",
      kind: "unknown",
    },
  ],
  errors: [],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** fetch stub: the library, the AI kit, the reply check and saving (records URLs and bodies). */
function stubServer(report: CheckReport = REPORT) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.startsWith("/api/locations/ai-kit")) return Promise.resolve(json(KIT));
    if (url === "/api/locations/check") return Promise.resolve(json(report));
    if (url === "/api/locations" && method === "POST")
      return Promise.resolve(
        json({ profile: body, builtin: false, unverified: [], assumptions: [] }, 201),
      );
    if (url === "/api/locations") return Promise.resolve(json(LOCATIONS));
    if (url === "/api/plans/3") return Promise.resolve(json({ id: 3, name: "Retire at 62" }));
    return Promise.resolve(json({}, 404));
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

async function open(plan: number | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LocationsPage route={{ plan, edit: null }} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Ask an AI chat to draft it" }));
  return screen.getByRole("dialog", { name: "Ask an AI chat" });
}

const sheet = () => screen.getByRole("dialog", { name: "Ask an AI chat" });

/** Step 1 for Boise, Idaho, then Next. */
function pickBoise() {
  fireEvent.change(within(sheet()).getByLabelText("Country"), { target: { value: "US" } });
  fireEvent.change(within(sheet()).getByLabelText("State or region (optional)"), {
    target: { value: "ID" },
  });
  fireEvent.change(within(sheet()).getByLabelText(/^Town/), { target: { value: "Boise" } });
  fireEvent.click(within(sheet()).getByRole("button", { name: "Next" }));
}

test("the level follows from the town and region; the name is in words", () => {
  const w = { country: "US", region: "ID", typed: false, town: "Boise", currency: null };
  expect(placeRequest(w)).toEqual({
    place: "Boise, Idaho",
    level: "city",
    country: "US",
    region: "ID",
    currency: "USD",
  });
  expect(placeRequest({ ...w, town: "" })).toMatchObject({ place: "Idaho", level: "state" });
  expect(placeRequest({ ...w, country: "IT", region: "", town: "" })).toMatchObject({
    place: "Italy",
    level: "country",
    currency: "EUR",
    region: undefined,
  });
});

test("step 1 shows only the place: lists for country and region, currency from the country", async () => {
  stubServer();
  const panel = await open();
  expect(within(panel).getByText("Step 1 of 3 · Which place?")).toBeTruthy();
  expect(within(panel).queryByText(/Step 2/)).toBeNull();
  expect(within(panel).queryByLabelText("AI reply")).toBeNull();
  // The unverified warning belongs to the check result, not the start.
  expect(within(panel).queryByText(/unverified/)).toBeNull();
  const next = within(panel).getByRole("button", { name: "Next" }) as HTMLButtonElement;
  expect(next.disabled).toBe(true);
  const country = within(panel).getByLabelText("Country") as HTMLSelectElement;
  expect(within(country).getByRole("option", { name: "Andorra" })).toBeTruthy();
  fireEvent.change(country, { target: { value: "IT" } });
  expect(within(panel).getByText("Currency: EUR (from the country)")).toBeTruthy();
  const region = within(panel).getByLabelText("State or region (optional)");
  expect(within(region).getByRole("option", { name: "Abruzzo" })).toBeTruthy();
  fireEvent.change(region, { target: { value: "__other__" } });
  expect(within(panel).getByLabelText("Region name")).toBeTruthy();
  fireEvent.change(within(panel).getByLabelText("Currency (3-letter code)"), {
    target: { value: "chf" },
  });
  expect(within(panel).getByText("Currency: CHF")).toBeTruthy();
  expect(next.disabled).toBe(false);
});

test("step 2 copies the request with the place's details; Back keeps the choices", async () => {
  const calls = stubServer();
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await open();
  pickBoise();
  expect(within(sheet()).getByText("Step 2 of 3 · Ask your AI chat")).toBeTruthy();
  expect(within(sheet()).getByText("Nothing is sent from this app.")).toBeTruthy();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Copy the request" }));
  await within(sheet()).findByText("Request copied. Paste it into your AI chat.");
  expect(writeText).toHaveBeenCalledWith(KIT.prompt);
  const kitCall = calls.find((c) => c.url.startsWith("/api/locations/ai-kit"))!;
  expect(Object.fromEntries(new URLSearchParams(kitCall.url.split("?")[1]))).toEqual({
    place: "Boise, Idaho",
    country: "US",
    level: "city",
    region: "ID",
    currency: "USD",
  });
  fireEvent.click(within(sheet()).getByRole("button", { name: "Back" }));
  expect((within(sheet()).getByLabelText(/^Town/) as HTMLInputElement).value).toBe("Boise");
});

test("without a clipboard the request is shown to copy by hand", async () => {
  stubServer();
  vi.stubGlobal("navigator", {});
  await open();
  pickBoise();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Copy the request" }));
  await within(sheet()).findByText(/Could not use the clipboard/);
  const box = within(sheet()).getByLabelText("Request for the AI chat") as HTMLTextAreaElement;
  expect(box.readOnly).toBe(true);
  expect(box.value).toBe(KIT.prompt);
});

test("the check shows counts and labels, and Save to my places saves without the JSON editor", async () => {
  const calls = stubServer();
  await open();
  pickBoise();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Next" }));
  fireEvent.change(within(sheet()).getByLabelText("AI reply"), {
    target: { value: "```json\n{}\n```" },
  });
  fireEvent.click(within(sheet()).getByRole("button", { name: "Check" }));
  const report = await within(sheet()).findByLabelText("Reply check report");
  expect(calls.find((c) => c.url === "/api/locations/check")!.body).toEqual({
    text: "```json\n{}\n```",
  });
  expect(within(report).getByText("✓ 1 value found")).toBeTruthy();
  expect(within(report).getByText(/⚠ 1 value still unknown/)).toBeTruthy();
  expect(within(report).getByText("Yearly health cost per person: 1200")).toBeTruthy();
  expect(within(report).getByText("Fixed for you (1)")).toBeTruthy();
  expect(within(report).getByText(/unverified until you check them/)).toBeTruthy();
  // L-S2: labels, never the value's path.
  expect(report.textContent).not.toMatch(/medicaid_expansion|minimum_annual/);
  // Without a plan there is no "use in my plan".
  expect(within(sheet()).queryByRole("button", { name: "Save and use in my plan" })).toBeNull();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Save to my places" }));
  expect(await screen.findByText("Boise, Idaho, United States saved to your places.")).toBeTruthy();
  expect(calls.find((c) => c.method === "POST" && c.url === "/api/locations")!.body).toEqual(
    PROFILE,
  );
  expect(screen.queryByLabelText("Place JSON")).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Ask an AI chat" })).toBeNull();
});

test("from a plan, Save and use in my plan saves and goes to the plan's tab", async () => {
  stubServer();
  await open(3);
  pickBoise();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Next" }));
  fireEvent.change(within(sheet()).getByLabelText("AI reply"), { target: { value: "{}" } });
  fireEvent.click(within(sheet()).getByRole("button", { name: "Check" }));
  await within(sheet()).findByLabelText("Reply check report");
  fireEvent.click(within(sheet()).getByRole("button", { name: "Save and use in my plan" }));
  await waitFor(() =>
    expect(window.location.hash).toBe("#/plans/3?in=locations&add_place=us-id-boise"),
  );
});

test("problems block saving and are listed with their plain label", async () => {
  const calls = stubServer({
    ok: false,
    profile: { ...PROFILE, fpl_area: "Mars" },
    repairs: [],
    unresolved: [],
    errors: [
      {
        path: "fpl_area",
        label: "Poverty-line area",
        message: "Input should be 'contiguous_48_and_dc', 'alaska' or 'hawaii'",
      },
    ],
  });
  await open();
  pickBoise();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Next" }));
  fireEvent.change(within(sheet()).getByLabelText("AI reply"), { target: { value: "{}" } });
  fireEvent.click(within(sheet()).getByRole("button", { name: "Check" }));
  const report = await within(sheet()).findByLabelText("Reply check report");
  expect(within(report).getByText("✕ 1 problem")).toBeTruthy();
  expect(within(report).getByText("Poverty-line area")).toBeTruthy();
  expect(within(report).queryByText("fpl_area")).toBeNull();
  const save = within(sheet()).getByRole("button", { name: "Save to my places" });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(save);
  expect(calls.some((c) => c.method === "POST" && c.url === "/api/locations")).toBe(false);
});

test("editing the reply after Back clears the stale check", async () => {
  stubServer();
  await open();
  pickBoise();
  fireEvent.click(within(sheet()).getByRole("button", { name: "Next" }));
  fireEvent.change(within(sheet()).getByLabelText("AI reply"), { target: { value: "{}" } });
  fireEvent.click(within(sheet()).getByRole("button", { name: "Check" }));
  await within(sheet()).findByLabelText("Reply check report");
  fireEvent.click(within(sheet()).getByRole("button", { name: "Back" }));
  fireEvent.change(within(sheet()).getByLabelText("AI reply"), { target: { value: "{} " } });
  expect(within(sheet()).queryByLabelText("Reply check report")).toBeNull();
  expect(within(sheet()).getByText("Step 3 of 3 · Paste the reply")).toBeTruthy();
});
