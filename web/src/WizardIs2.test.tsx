import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import Wizard from "./Wizard";
import { MCCALL, SAMPLE, STUTTGART, SULMONA } from "./testFixtures";
import { fakeServer } from "./testServer";
import { blankDraft } from "./wizardDraft";

// UX I-S2 (input-screens.md §0 I1/I2, criterion 1): a new plan holds no sample data the user
// never typed. Synthetic scenarios only.
beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

/** The sample as the server sends it: a person, heirs, coverage and three places. */
const FULL: Scenario = {
  ...SAMPLE,
  taxpayer: {
    ...SAMPLE.taxpayer,
    name: "Alex",
    wages: "150000.00",
    social_security: { pia_monthly: "3200.00", claim_age_years: 67, claim_age_months: 0 },
  },
  health: {
    coverage: [
      { person: "taxpayer", kind: "employer", start_year: 2026, end_year: 2030 },
      { person: "taxpayer", kind: "aca", start_year: 2031, end_year: 2033, slcsp_annual: "11000" },
    ],
    near_cliff_margin: "5000.00",
  } as Scenario["health"],
  location: MCCALL,
  locations: [STUTTGART, SULMONA, MCCALL],
  estate: {
    heirs: [{ id: "jordan", name: "Jordan", relationship: "child" } as never],
    designations: [{ account_id: "cash", primary: [] }],
    heir_policy: "tax_minimizing",
    spouse_election: "treat_as_own",
  },
};

function setup() {
  const server = fakeServer();
  const real = server.fetchMock.getMockImplementation()!;
  server.fetchMock.mockImplementation(async (input, init) =>
    String(input) === "/api/projection/sample"
      ? new Response(JSON.stringify(FULL))
      : real(input, init),
  );
  const onCreated = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Wizard onCancel={vi.fn()} onCreated={onCreated} />
    </QueryClientProvider>,
  );
  return { server, onCreated };
}

/** Jump to the last step from the step list (there is no Skip to review any more). */
const toReview = () =>
  fireEvent.click(
    within(screen.getByRole("list", { name: "Steps" })).getByRole("button", {
      name: "Review and create",
    }),
  );

const posts = (server: ReturnType<typeof fakeServer>) =>
  server.fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === "/api/plans" && init?.method === "POST",
  );

test("the blank draft drops the sample person, heirs, coverage and places", () => {
  const d = blankDraft(FULL);
  expect(d.taxpayer).toMatchObject({
    name: "",
    birth_date: "",
    retirement_date: null,
    wages: "0.00",
    social_security: null,
    life_expectancy: FULL.taxpayer.life_expectancy, // a starting value, listed in Review
  });
  expect(d.estate?.heirs).toEqual([]);
  expect(d.estate?.designations).toEqual([]);
  expect(d.estate?.heir_policy).toBe("tax_minimizing");
  expect(d.health?.coverage).toEqual([]);
  expect(d.health?.near_cliff_margin).toBe("5000.00");
  expect(d.location).toBeNull();
  expect(d.locations).toEqual([]);
  expect(FULL.estate!.heirs).toHaveLength(1); // the sample itself is not mutated
});

test("step 1 asks where you live from the library; the plan holds only that place", async () => {
  const { server, onCreated } = setup();
  await screen.findByRole("heading", { name: "About you" });
  expect(screen.getByLabelText("Your first name")).toHaveValue("");
  expect(screen.getByLabelText(/^Date of birth/)).toHaveValue("");
  const where = screen.getByLabelText("Where do you live?");
  expect(where).toHaveValue("");
  await waitFor(() =>
    expect(
      within(where).getByRole("option", { name: "McCall, Idaho, United States" }),
    ).toBeTruthy(),
  );
  fireEvent.change(where, { target: { value: MCCALL.id } });
  fireEvent.change(screen.getByLabelText(/^Date of birth/), { target: { value: "1968-03-15" } });
  toReview();
  fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(1));
  expect(posts(server)).toHaveLength(1);
  const saved = server.plans.get(1)!.scenarios.get(1)!;
  expect(saved.location?.id).toBe(MCCALL.id);
  expect(saved.locations!.map((p) => p.id)).toEqual([MCCALL.id]);
  expect(saved.estate?.heirs).toEqual([]);
  expect(saved.health?.coverage).toEqual([]);
  expect(saved.taxpayer).toMatchObject({ name: "", wages: "0.00", social_security: null });
});

test("choosing no place leaves the plan without one", async () => {
  setup();
  await screen.findByRole("heading", { name: "About you" });
  const where = screen.getByLabelText("Where do you live?");
  await waitFor(() => expect(within(where).getAllByRole("option").length).toBeGreaterThan(1));
  fireEvent.change(where, { target: { value: STUTTGART.id } });
  fireEvent.change(where, { target: { value: "" } });
  toReview();
  const list = screen.getByRole("list", { name: "Unfinished items" });
  expect(within(list).getByText(/where you live isn't picked/i)).toBeInTheDocument();
});

test("Review lists what is not entered and every value still at its starting value", async () => {
  setup();
  await screen.findByRole("heading", { name: "About you" });
  toReview();
  const list = screen.getByRole("list", { name: "Unfinished items" });
  for (const text of [
    /where you live isn't picked/i,
    /no retirement date/i,
    /social security isn't entered/i,
    /annual spending is still the starting value/i,
    /plan-until age \(92\) is still the starting value/i,
    /inflation and returns are still the starting values/i,
  ])
    expect(within(list).getByText(text)).toBeInTheDocument();
  // Heirs and coverage were never asked: nothing about them is carried over.
  expect(screen.queryByText("Jordan")).toBeNull();
});

test("Create waits for the birth date: nothing is posted and the step is named", async () => {
  const { server, onCreated } = setup();
  await screen.findByRole("heading", { name: "About you" });
  toReview();
  fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Fill these in first");
  expect(alert).toHaveTextContent("Your birth date");
  expect(posts(server)).toHaveLength(0);
  expect(onCreated).not.toHaveBeenCalled();
  fireEvent.click(within(alert).getByRole("button", { name: "Go to About you" }));
  expect(screen.getByRole("heading", { name: "About you" })).toHaveFocus();
});

test("retiring before 65 says the years until Medicare have no coverage entered", async () => {
  setup();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.change(screen.getByLabelText(/^Date of birth/), { target: { value: "1968-03-15" } });
  fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
  fireEvent.change(screen.getByLabelText(/^I plan to stop on/), {
    target: { value: "2030-07-01" },
  });
  toReview();
  const list = screen.getByRole("list", { name: "Unfinished items" });
  expect(
    within(list).getByText(/health insurance from 2030 until medicare in 2033 isn't entered/i),
  ).toBeInTheDocument();
  expect(within(list).queryByText(/no retirement date/i)).toBeNull();
});
