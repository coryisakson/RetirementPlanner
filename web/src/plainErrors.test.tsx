import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError, describeError, type Scenario } from "./api";
import { planEnd } from "./costWarnings";
import { importErrorText, plainError, serverIssue } from "./errors";
import { startYearBounds } from "./ScenarioForm";
import ProjectionPage from "./ProjectionPage";
import { retryUnlessNotFound } from "./queryRetry";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding } from "./testServer";

// UX I-S1: plain errors. Synthetic households only.
beforeEach(() => legacyLanding());
afterEach(() => vi.restoreAllMocks());

/** Developer text that must never reach the screen (input-screens.md §20, criterion 5). */
const RAW = /\b[a-z_]+\.[a-z_]+(\.\d+)?\b|Value error|Input should be/;

const named: Scenario = {
  ...SAMPLE,
  taxpayer: { ...SAMPLE.taxpayer, name: "Alex" },
  spouse: { ...SAMPLE.spouse!, name: "Sam" },
};

const apiError = (status: number, detail: unknown) => {
  const body = { detail };
  return new ApiError(describeError(status, body), status, body.detail);
};

test("a server path and message read as the visible label and plain words", () => {
  expect(
    serverIssue(
      "taxpayer.birth_date",
      "Input should be a valid date or datetime, input is too short",
      named,
    ),
  ).toEqual({ label: "Alex › Birth date", message: "Enter a date." });
  // Before names exist the person is "You" / "Your spouse", never "taxpayer".
  expect(serverIssue("scenario.spouse.life_expectancy", "Field required", SAMPLE).label).toBe(
    "Your spouse › Life expectancy",
  );
  expect(serverIssue("start_year", "Field required").label).toBe("Start year");
  expect(serverIssue("accounts.1.balance", "Input should be a valid number", SAMPLE)).toEqual({
    label: "Savings › Balance",
    message: "Enter a number.",
  });
});

test("a coverage overlap names the person and the first shared year", () => {
  const overlap: Scenario = {
    ...named,
    health: {
      coverage: [
        { person: "taxpayer", kind: "aca", start_year: 2030, end_year: 2032, slcsp_annual: "0" },
        { person: "taxpayer", kind: "employer", start_year: 2031 },
      ],
      prior_magi: {},
      near_cliff_margin: "5000",
    },
  };
  expect(
    serverIssue("health", "Value error, coverage periods for taxpayer overlap", overlap),
  ).toEqual({ label: "Health care", message: "Alex has two coverages in 2031." });
});

test("one formatter for every error: no paths, no Pydantic words", () => {
  const blocked = apiError(409, {
    blocked: [{ path: "aca.subsidy_cliff", needed_by: "aca_credit" }],
  });
  const many = apiError(422, [
    { loc: ["body", "scenario", "taxpayer", "birth_date"], msg: "Input should be a valid date" },
    { loc: ["body", "scenario", "start_year"], msg: "Field required" },
  ]);
  for (const e of [blocked, many, new TypeError("Failed to fetch"), apiError(500, null)])
    expect(plainError(e, named)).not.toMatch(RAW);
  expect(plainError(many, named)).toBe(
    "Alex › Birth date: Enter a date. · Start year: This field is required.",
  );
  // A message that starts with a name keeps its capital.
  const overlap = apiError(422, [
    { loc: ["body", "health"], msg: "Value error, coverage periods for taxpayer overlap" },
  ]);
  expect(plainError(overlap, named)).toBe(
    "Health care: Alex has two coverages for the same years.",
  );
  expect(plainError(new TypeError("Failed to fetch"))).toMatch(/Can't reach the planner/);
});

test("import errors say what file is wanted", () => {
  expect(importErrorText(new ApiError("That file is not valid JSON.", 400))).toBe(
    "This isn't a plan file. Choose a file you exported from Retirement & Tax Planner (.json).",
  );
  expect(
    importErrorText(apiError(422, [{ loc: ["body", "format"], msg: "not a plan export" }])),
  ).toMatch(/^This isn't a plan file/);
  expect(
    importErrorText(
      apiError(422, [
        {
          loc: ["body", "export_version"],
          msg: "unsupported export_version 2; this app reads 1",
        },
      ]),
    ),
  ).toBe("This file is from a newer version of the app. Update the app, then try again.");
  const bad = importErrorText(
    apiError(422, [
      { loc: ["body", "versions", 0, "scenario", "taxpayer", "birth_date"], msg: "Field required" },
    ]),
  );
  expect(bad).toBe("Version 1 › You › Birth date: This field is required.");
});

test("a 422 or other refusal is not asked again", () => {
  expect(retryUnlessNotFound(0, apiError(422, []))).toBe(false);
  expect(retryUnlessNotFound(0, new ApiError("gone", 404))).toBe(false);
  expect(retryUnlessNotFound(0, new ApiError("busy", 503))).toBe(true);
  expect(retryUnlessNotFound(0, new TypeError("Failed to fetch"))).toBe(true);
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

async function openPlan(scenario: Scenario = named) {
  const server = fakeServer();
  server.addPlan("Our plan", scenario);
  render(
    <QueryClientProvider client={client()}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  const form = await screen.findByRole("form", { name: "Scenario" });
  return { server, form };
}

test("a refused run shows plain words with Go to field, which focuses the field", async () => {
  const server = fakeServer();
  server.run = () =>
    new Response(
      JSON.stringify({
        detail: [
          {
            loc: ["body", "taxpayer", "birth_date"],
            msg: "Input should be a valid date or datetime, input is too short",
          },
        ],
      }),
      { status: 422 },
    );
  server.addPlan("Our plan", named);
  render(
    <QueryClientProvider client={client()}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  const alert = await screen.findByTestId("run-error");
  expect(alert).toHaveTextContent("Alex › Birth date: Enter a date.");
  expect(document.body.textContent).not.toMatch(/Input should be|taxpayer\.birth_date/);
  fireEvent.click(within(alert).getByRole("button", { name: "Go to field" }));
  const form = screen.getByRole("form", { name: "Scenario" });
  await waitFor(() => expect(within(form).getAllByLabelText(/^Birth date/)[0]).toHaveFocus());
});

test("Save stays clickable: with a problem it focuses the first bad field and says what to fix", async () => {
  const { form, server } = await openPlan();
  const before = server.plans.get(1)!.detail.versions.length;
  const birth = within(form).getAllByLabelText(/^Birth date/)[0];
  fireEvent.change(birth, { target: { value: "" } });
  expect(birth).toBeRequired();
  const save = screen.getByRole("button", { name: /^Save/ });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  const note = await screen.findByTestId("save-blocked");
  expect(note).toHaveTextContent("Can't save yet — 1 thing to fix: Alex › Birth date");
  await waitFor(() => expect(birth).toHaveFocus());
  expect(server.plans.get(1)!.detail.versions.length).toBe(before);
  // The field says it in words, not the browser's.
  expect(within(form).getAllByText("Enter a date.").length).toBeGreaterThan(0);
  fireEvent.change(birth, { target: { value: "1968-03-15" } });
  await waitFor(() => expect(screen.queryByTestId("save-blocked")).toBeNull());
});

test("an overlapping coverage is reported at the row before anything is saved", async () => {
  const { form } = await openPlan({
    ...named,
    health: {
      coverage: [
        { person: "taxpayer", kind: "employer", start_year: 2026 },
        { person: "taxpayer", kind: "medicare", start_year: 2026 },
      ],
      prior_magi: {},
      near_cliff_margin: "5000",
    },
  });
  fireEvent.click(screen.getByRole("tab", { name: /^Health/ }));
  const groups = within(form).getAllByRole("group", { name: /^Coverage Alex/ });
  expect(within(groups[1]).getByText("Alex has two coverages in 2026.")).toBeInTheDocument();
  // A new row that would overlap says so in its draft and cannot be added (I-S3).
  fireEvent.click(within(form).getByRole("button", { name: "Add coverage" }));
  const draft = screen.getByRole("dialog", { name: "New coverage" });
  expect(within(draft).getByText(/Alex has two coverages in 2027\. Change the years/)).toBeTruthy();
  expect(within(draft).getByRole("button", { name: "Add coverage" })).toBeDisabled();
  fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  expect(await screen.findByTestId("save-blocked")).toHaveTextContent(
    "Health care › Alex: Alex has two coverages in 2026.",
  );
});

test("timeline and repeat years are bounded by the plan's years", () => {
  // SAMPLE ends in 2027; with no end year it runs to the last life expectancy (1970 + 95).
  expect(planEnd(named)).toBe(2027);
  expect(planEnd({ ...named, end_year: null })).toBe(2065);
  // No birth date yet: no upper bound rather than a wrong one.
  expect(
    planEnd({ ...named, end_year: null, taxpayer: { ...named.taxpayer, birth_date: "" } }),
  ).toBeUndefined();
});

test("the start year is near today, and a plan's own start year stays allowed", async () => {
  expect(startYearBounds(2026, 2026)).toEqual({ min: 2025, max: 2027 });
  expect(startYearBounds(2024, 2028)).toEqual({ min: 2024, max: 2029 });
  const { form } = await openPlan();
  // (The Spending tab's "Repeat an item" helper has its own "Start year" box: pick the plan's.)
  const start = within(form)
    .getAllByLabelText(/^Start year/)
    .find((el) => el.getAttribute("data-path") === "start_year")!;
  const thisYear = new Date().getFullYear();
  expect(start).toHaveAttribute("min", String(Math.min(named.start_year, thisYear - 1)));
  expect(start).toHaveAttribute("max", String(Math.max(named.start_year, thisYear + 1)));
  fireEvent.change(start, { target: { value: "1980" } });
  fireEvent.blur(start);
  expect(start).toHaveAttribute("aria-invalid", "true");
  expect(within(form).getByText(/^Enter a number between/)).toBeInTheDocument();
});

test("a blank required value that arrives with the plan is flagged on load", async () => {
  const { form } = await openPlan({
    ...named,
    taxpayer: { ...named.taxpayer, life_expectancy: null as unknown as number },
  });
  const life = within(form).getAllByLabelText(/^Life expectancy \(age\)/)[0];
  await waitFor(() => expect(life).toHaveAttribute("aria-invalid", "true"));
  expect(within(form).getByText("Life expectancy is required")).toBeInTheDocument();
});

test("a saved plan runs with exactly its saved inputs (no change to results)", async () => {
  const { server } = await openPlan();
  await waitFor(() =>
    expect(server.fetchMock.mock.calls.some(([u]) => String(u).includes("/versions/1/run"))).toBe(
      true,
    ),
  );
  // Opening the plan wrote no draft: the inputs the run used are the saved ones.
  expect(
    server.fetchMock.mock.calls.some(
      ([u, init]) => String(u).endsWith("/draft") && init?.method === "PUT",
    ),
  ).toBe(false);
  expect(server.plans.get(1)!.scenarios.get(1)).toEqual(named);
});
