import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountPlan, Scenario } from "./api";
import { DRAFT_DELAY_MS } from "./ProjectionPage";
import ProjectionPage from "./ProjectionPage";
import PlansPage from "./PlansPage";
import ScenarioForm from "./ScenarioForm";
import Wizard from "./Wizard";
import css from "./styles.css?raw";
import { SAMPLE } from "./testFixtures";
import {
  SAVE_BUTTON,
  fakeServer,
  legacyLanding,
  openDrawer,
  openHistory,
  openTab,
  saveMenuButton,
} from "./testServer";
import { DRAFT_KEY } from "./wizardDraft";

// UX input-screens slice I-S0: no input is lost without a confirm, drafts are complete.
// Synthetic scenarios only.

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const SPOUSE_401K: AccountPlan = {
  account: {
    kind: "employer_plan",
    id: "spouse-401k",
    name: "Sam's 401(k)",
    owner: "spouse",
    plan_type: "401k",
    pre_tax: "80000",
    roth_contributions: "0",
    roth_earnings: "0",
  },
  asset_mix: { stocks: "0.60", bonds: "0.40" },
};

const COUPLE: Scenario = {
  ...SAMPLE,
  spouse: { ...SAMPLE.spouse!, name: "Sam" },
  accounts: [...SAMPLE.accounts, SPOUSE_401K],
};

let latest: Scenario | null = null;

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        latest = s;
        setScenario(s);
      }}
    />
  );
}

function renderForm(initial: Scenario) {
  latest = null;
  fakeServer(); // the locations tab queries the location library
  render(
    <QueryClientProvider client={client()}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
}

// --- filing status, spouse, after-tax feature -----------------------------------------------------

test("Single asks first, naming the spouse and their accounts; Cancel keeps everything", () => {
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  renderForm(COUPLE);
  const status = screen.getByLabelText("Filing status");
  fireEvent.change(status, { target: { value: "single" } });
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0][0]).toMatch(/Remove Sam/);
  expect(ask.mock.calls[0][0]).toMatch(/Sam's 401\(k\)/);
  expect(latest).toBeNull(); // nothing written
  expect(status).toHaveValue("mfj");
});

test("Head of household after OK removes the spouse and their accounts", () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  renderForm(COUPLE);
  fireEvent.change(screen.getByLabelText("Filing status"), { target: { value: "hoh" } });
  expect(latest!.filing_status).toBe("hoh");
  expect(latest!.spouse).toBeNull();
  expect(latest!.accounts.map((a) => a.account.id)).not.toContain("spouse-401k");
});

test("a single filer switching status is not asked", () => {
  const ask = vi.spyOn(window, "confirm");
  renderForm({ ...SAMPLE, filing_status: "single", spouse: null });
  fireEvent.change(screen.getByLabelText("Filing status"), { target: { value: "hoh" } });
  expect(ask).not.toHaveBeenCalled();
  expect(latest!.filing_status).toBe("hoh");
});

const AFTER_TAX_PLAN: AccountPlan = {
  account: {
    kind: "employer_plan",
    id: "empower",
    name: "Empower 401(k)",
    owner: "taxpayer",
    plan_type: "401k",
    pre_tax: "0",
    roth_contributions: "0",
    roth_earnings: "0",
    after_tax_basis: "1200",
    after_tax_earnings: "300",
    features: {
      allows_after_tax: true,
      allows_in_plan_roth_conversion: false,
      allows_roth_employer_contributions: false,
    },
  },
  asset_mix: { stocks: "0.60", bonds: "0.40" },
  contributions: { employee_deferral: "20000", employer: "0", after_tax: "5000" },
};

test("unticking the after-tax feature says what it clears; Cancel keeps the money", () => {
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  renderForm({ ...SAMPLE, accounts: [AFTER_TAX_PLAN] });
  openTab("Savings and accounts");
  openDrawer("Empower 401(k)");
  const box = screen.getByLabelText("Plan allows after-tax (non-Roth) contributions");
  fireEvent.click(box);
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0][0]).toMatch(/\$1,500 of after-tax balance/);
  expect(ask.mock.calls[0][0]).toMatch(/\$5,000 yearly after-tax contribution/);
  expect(latest).toBeNull();
  expect(box).toBeChecked();
});

test("unticking the after-tax feature with nothing entered is not asked", () => {
  const ask = vi.spyOn(window, "confirm");
  const empty: AccountPlan = {
    ...AFTER_TAX_PLAN,
    account: { ...AFTER_TAX_PLAN.account, after_tax_basis: "0", after_tax_earnings: "0" },
    contributions: { employee_deferral: "20000", employer: "0", after_tax: "0" },
  };
  renderForm({ ...SAMPLE, accounts: [empty] });
  openTab("Savings and accounts");
  openDrawer("Empower 401(k)");
  fireEvent.click(screen.getByLabelText("Plan allows after-tax (non-Roth) contributions"));
  expect(ask).not.toHaveBeenCalled();
  expect(latest!.accounts[0].account.features!.allows_after_tax).toBe(false);
});

// --- wizard ---------------------------------------------------------------------------------------

function renderWizard() {
  fakeServer();
  render(
    <QueryClientProvider client={client()}>
      <Wizard onCancel={vi.fn()} />
    </QueryClientProvider>,
  );
}

const stored = () => JSON.parse(window.sessionStorage.getItem(DRAFT_KEY)!) as Scenario;

test("wizard: unticking a spouse with a name asks first; Cancel keeps the spouse", async () => {
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("radio", { name: "Me and my spouse/partner" }));
  fireEvent.change(screen.getByLabelText("Your spouse's first name"), { target: { value: "Sam" } });
  await waitFor(() => expect(stored().spouse?.name).toBe("Sam"));

  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("radio", { name: "Just me" }));
  expect(ask.mock.calls[0][0]).toMatch(/Remove Sam/);
  expect(screen.getByRole("radio", { name: "Me and my spouse/partner" })).toBeChecked();
  expect(stored().spouse?.name).toBe("Sam");
});

test("wizard: Back stays enabled while a field is invalid", async () => {
  renderWizard();
  await screen.findByRole("heading", { name: "About you" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("heading", { name: "Your savings" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("heading", { name: "Income and Social Security" });
  const wages = screen.getAllByLabelText(/Annual wages/)[0];
  fireEvent.change(wages, { target: { value: "" } });
  fireEvent.blur(wages);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled());
  const back = screen.getByRole("button", { name: "Back" });
  expect(back).toBeEnabled();
  fireEvent.click(back);
  expect(screen.getByRole("heading", { name: "Your savings" })).toBeInTheDocument();
});

// --- plan page: discard, restore, open version, drafts --------------------------------------------

function renderPage() {
  legacyLanding();
  return render(
    <QueryClientProvider client={client()}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
}

const SPENDING = "Yearly spending (today's $)";

const draftPuts = (server: ReturnType<typeof fakeServer>) =>
  server.fetchMock.mock.calls.filter(
    ([u, init]) => String(u) === "/api/plans/1/draft" && (init as RequestInit)?.method === "PUT",
  );

test("Discard changes asks first; Cancel keeps the edit", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "77000" } });
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(saveMenuButton("Discard changes since version 1…"));
  expect(ask.mock.calls[0][0]).toMatch(/Discard your changes since version 1/);
  expect(screen.getByLabelText(SPENDING)).toHaveValue(77000);

  ask.mockReturnValue(true);
  fireEvent.click(saveMenuButton("Discard changes since version 1…"));
  await waitFor(() =>
    expect(screen.getByLabelText(SPENDING, { selector: "input" })).toHaveValue(
      Number(SAMPLE.spending.annual),
    ),
  );
});

test("Restore and Open version ask first while there are unsaved changes", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  server.saveVersion(1, { ...SAMPLE, name: "Second try" }, "v2 note");
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "77000" } });
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  openHistory();
  fireEvent.click(screen.getByRole("button", { name: "Restore version 1" }));
  expect(ask.mock.calls[0][0]).toMatch(/unsaved changes/);
  fireEvent.click(screen.getByRole("button", { name: "Open this version (1)" }));
  expect(ask).toHaveBeenCalledTimes(2);
  // Neither went ahead: no restore request, still on version 2 with the edit.
  expect(server.fetchMock.mock.calls.some(([u]) => String(u).endsWith("/versions/1/restore"))).toBe(
    false,
  );
  expect(server.plans.get(1)!.detail.versions).toHaveLength(2);
  expect(screen.getByLabelText(SPENDING, { selector: "input" })).toHaveValue(77000);
});

test("Restore without unsaved changes does not ask", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  server.saveVersion(1, { ...SAMPLE, name: "Second try" });
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  const ask = vi.spyOn(window, "confirm");
  openHistory();
  fireEvent.click(screen.getByRole("button", { name: "Restore version 1" }));
  expect(await screen.findByText(/All saved · version 3/)).toBeInTheDocument();
  expect(ask).not.toHaveBeenCalled();
});

test("typing a value back to the saved one removes the server draft", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const first = renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "77000" } });
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).not.toBeNull());
  fireEvent.change(screen.getByLabelText(SPENDING), {
    target: { value: SAMPLE.spending.annual },
  });
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).toBeNull());
  // The write back sends the saved version's scenario itself.
  const last = draftPuts(server).at(-1)!;
  const body = JSON.parse(String((last[1] as RequestInit).body)) as { scenario: Scenario };
  expect(body.scenario).toEqual(SAMPLE);

  first.unmount();
  renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  expect(screen.getByTestId("save-chip")).toHaveTextContent("All saved · version 1");
});

test("leaving within the autosave delay still keeps the last keystroke", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const page = renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "66000" } });
  expect(draftPuts(server)).toHaveLength(0); // still inside the delay
  page.unmount();
  await waitFor(() =>
    expect(server.plans.get(1)!.detail.draft?.scenario.spending.annual).toBe("66000"),
  );
  expect(DRAFT_DELAY_MS).toBeGreaterThan(0);
});

test("saving within the autosave delay does not leave a draft behind", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  const page = renderPage();
  await screen.findByRole("form", { name: "Scenario" });
  fireEvent.change(screen.getByLabelText(SPENDING), { target: { value: "66000" } });
  fireEvent.click(screen.getByRole("button", SAVE_BUTTON));
  expect(await screen.findByText(/All saved · version 2/)).toBeInTheDocument();
  page.unmount();
  await new Promise((r) => setTimeout(r, DRAFT_DELAY_MS + 50));
  expect(server.plans.get(1)!.detail.draft).toBeNull();
  expect(draftPuts(server)).toHaveLength(0);
});

// --- plans list: archive --------------------------------------------------------------------------

test("Archive asks first; Cancel keeps the plan in the list", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  render(
    <QueryClientProvider client={client()}>
      <PlansPage onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(await screen.findByLabelText(/More actions for Our plan/));
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(ask.mock.calls[0][0]).toMatch(/Archive "Our plan"/);
  expect(server.plans.get(1)!.detail.archived).toBe(false);
});

// --- heir editor, panels, help, focus -------------------------------------------------------------

const WITH_HEIR: Scenario = {
  ...SAMPLE,
  estate: {
    heirs: [
      {
        id: "heir-1",
        name: "Jo",
        relationship: "child",
        birth_date: "1999-05-01",
        income: "50000",
        filing_status: "single",
      },
    ],
    designations: [],
  } as unknown as Scenario["estate"],
};

test("the heir editor's delete is a red text button, not the primary", () => {
  renderForm(WITH_HEIR);
  openTab("Heirs");
  openDrawer("Jo");
  const del = screen.getByRole("button", { name: "Delete heir" });
  expect(del).toHaveClass("danger-text");
  expect(screen.getByRole("button", { name: "Done" })).not.toHaveClass("secondary");
});

test("a side panel focuses its first field and keeps Tab inside", () => {
  renderForm(WITH_HEIR);
  openTab("Heirs");
  openDrawer("Jo");
  const panel = screen.getByRole("dialog");
  const first = within(panel).getAllByRole("textbox")[0];
  expect(first).toHaveFocus();
  const close = within(panel).getByRole("button", { name: "Close" });
  const focusable = panel.querySelectorAll<HTMLElement>(
    "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, a[href], summary",
  );
  focusable[focusable.length - 1].focus();
  fireEvent.keyDown(focusable[focusable.length - 1], { key: "Tab" });
  expect(close).toHaveFocus(); // wrapped to the first control (the header's Close)
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(focusable[focusable.length - 1]).toHaveFocus();
});

test("Esc outside the side panel leaves it open", () => {
  renderForm(WITH_HEIR);
  openTab("Heirs");
  openDrawer("Jo");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  fireEvent.keyDown(within(screen.getByRole("dialog")).getAllByRole("textbox")[0], {
    key: "Escape",
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

/** Declarations of the base (non-media) rules whose selector list contains `selector`. */
function rule(selector: string): string {
  const base = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{[\s\S]*?\n\}\n/g, "");
  const out: string[] = [];
  for (const m of base.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (
      m[1]
        .split(",")
        .map((s) => s.trim())
        .includes(selector)
    )
      out.push(m[2]);
  return out.join("\n");
}

test("panels are one column, and the help '?' fits its label line", () => {
  expect(rule(".drawer-body .row")).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
  // The label line is as tall as the 1.5rem "?" circle, so the circle cannot reach the input.
  expect(rule(".has-help > .field > span:first-child")).toMatch(/line-height: 1.5rem/);
});

test("the wizard heading shows no outline when focus moves there by script", () => {
  expect(rule(".wizard-step h3:focus")).toMatch(/outline: none/);
  expect(rule(".wizard-step h3:focus-visible")).toMatch(/outline: 2px solid/);
});
