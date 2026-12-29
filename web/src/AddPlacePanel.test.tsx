import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { CheckReport, LocationProfile } from "./api";
import LocationsPage from "./LocationsPage";
import { LOCATIONS } from "./testFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
  health: { kind: "us_cliffs" },
};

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

/** fetch stub: the profile library, the AI kit and the reply check (records the URLs and bodies). */
function stubServer(report: CheckReport = REPORT) {
  const calls: { url: string; body?: unknown }[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("/api/locations/ai-kit")) return Promise.resolve(json(KIT));
    if (url === "/api/locations/check") return Promise.resolve(json(report));
    if (url === "/api/locations") return Promise.resolve(json(LOCATIONS));
    return Promise.resolve(json({}, 404));
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LocationsPage />
    </QueryClientProvider>,
  );
  return screen.findByRole("region", { name: "Add a place with an AI chat" });
}

test("the page explains profiles and offers the AI panel above the list", async () => {
  stubServer();
  const panel = await open();
  expect(screen.getByRole("region", { name: "What is a place?" })).toBeTruthy();
  expect(screen.getByText(/per city only when the city has its own income tax/)).toBeTruthy();
  expect(within(panel).getByText(/unverified and are saved as unverified/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start from blank" })).toBeTruthy();
  for (const label of [
    "Place name",
    "Level",
    "Country (2-letter code)",
    "Currency (3-letter code)",
  ])
    expect(within(panel).getByLabelText(label)).toBeTruthy();
  expect((within(panel).getByLabelText("Country (2-letter code)") as HTMLInputElement).value).toBe(
    "US",
  );
  expect(
    (within(panel).getByRole("button", { name: "Copy the prompt" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("copy the prompt asks the server for it and writes it to the clipboard", async () => {
  const calls = stubServer();
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const panel = await open();
  fireEvent.change(within(panel).getByLabelText("Place name"), {
    target: { value: "Boise, Idaho" },
  });
  fireEvent.change(within(panel).getByLabelText("Level"), { target: { value: "city" } });
  fireEvent.change(within(panel).getByLabelText("State or province code (optional)"), {
    target: { value: "id" },
  });
  fireEvent.click(within(panel).getByRole("button", { name: "Copy the prompt" }));
  await within(panel).findByText("Prompt copied. Paste it into your AI chat.");
  expect(writeText).toHaveBeenCalledWith(KIT.prompt);
  const kitCall = calls.find((c) => c.url.startsWith("/api/locations/ai-kit"))!;
  const q = new URLSearchParams(kitCall.url.split("?")[1]);
  expect(Object.fromEntries(q)).toEqual({
    place: "Boise, Idaho",
    country: "US",
    level: "city",
    region: "ID",
    currency: "USD",
  });
});

test("without a clipboard the prompt is shown to copy by hand", async () => {
  stubServer();
  vi.stubGlobal("navigator", {});
  const panel = await open();
  fireEvent.change(within(panel).getByLabelText("Place name"), { target: { value: "Boise" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Copy the prompt" }));
  await within(panel).findByText(/Could not use the clipboard/);
  const box = within(panel).getByLabelText("Prompt for the AI chat") as HTMLTextAreaElement;
  expect(box.readOnly).toBe(true);
  expect(box.value).toBe(KIT.prompt);
});

test("country changes suggest a currency", async () => {
  stubServer();
  const panel = await open();
  fireEvent.change(within(panel).getByLabelText("Country (2-letter code)"), {
    target: { value: "it" },
  });
  expect((within(panel).getByLabelText("Currency (3-letter code)") as HTMLInputElement).value).toBe(
    "EUR",
  );
});

test("check reply lists what was fixed and what is unknown, then Review opens the editor", async () => {
  const calls = stubServer();
  const panel = await open();
  fireEvent.change(within(panel).getByLabelText("AI reply"), {
    target: { value: "```json\n{}\n```" },
  });
  fireEvent.click(within(panel).getByRole("button", { name: "Check reply" }));
  const report = await within(panel).findByLabelText("Reply check report");
  expect(calls.find((c) => c.url === "/api/locations/check")!.body).toEqual({
    text: "```json\n{}\n```",
  });
  expect(within(report).getByText("Fixed for you")).toBeTruthy();
  expect(within(report).getByText(/was missing: set to unknown/)).toBeTruthy();
  // L-S2: labels, never the value's path.
  expect(report.textContent).not.toMatch(/medicaid_expansion/);
  expect(within(report).getByText("Still unknown (blocks only runs that need them)")).toBeTruthy();
  expect(within(report).getByText(/blocks only the runs that need it/)).toBeTruthy();
  expect(within(report).getByText("No problems.")).toBeTruthy();
  fireEvent.click(within(report).getByRole("button", { name: "Review and create" }));
  const editor = (await screen.findByLabelText("Place JSON")) as HTMLTextAreaElement;
  expect(JSON.parse(editor.value)).toEqual(PROFILE);
  expect(screen.getByRole("button", { name: "Create place" })).toBeTruthy();
});

test("problems disable Review and create and are listed with their plain label", async () => {
  stubServer({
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
  const panel = await open();
  fireEvent.change(within(panel).getByLabelText("AI reply"), { target: { value: "{}" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Check reply" }));
  const report = await within(panel).findByLabelText("Reply check report");
  expect(within(report).getByText("Poverty-line area")).toBeTruthy();
  expect(within(report).queryByText("fpl_area")).toBeNull();
  expect(within(report).getByText(/Input should be/)).toBeTruthy();
  const create = within(report).getByRole("button", {
    name: "Review and create",
  }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  fireEvent.click(create);
  expect(screen.queryByLabelText("Place JSON")).toBeNull();
});

test("editing the reply clears a stale report", async () => {
  stubServer();
  const panel = await open();
  const reply = within(panel).getByLabelText("AI reply");
  fireEvent.change(reply, { target: { value: "{}" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Check reply" }));
  await within(panel).findByLabelText("Reply check report");
  fireEvent.change(reply, { target: { value: "{} " } });
  await waitFor(() => expect(within(panel).queryByLabelText("Reply check report")).toBeNull());
});
