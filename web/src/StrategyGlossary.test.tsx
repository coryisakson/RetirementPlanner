import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage from "./ProjectionPage";
import { STRATEGY_GLOSSARY } from "./strategyGlossaryData";
import { GLOSSARY_PICKERS } from "./StrategyGlossary";
import { expandStrategyBar, fakeServer } from "./testServer";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/plans/1");
});
afterEach(() => vi.restoreAllMocks());

function openPage() {
  fakeServer().addPlan("Synthetic plan");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
}

const PICKER_LABELS: Record<string, string> = {
  spending: "Spending strategy",
  withdrawal: "Withdrawal policy",
  conversion: "Roth conversion policy",
  market: "Market model",
};

test("every option the four pickers render has a glossary entry", async () => {
  openPage();
  await expandStrategyBar();
  for (const [id, label] of Object.entries(PICKER_LABELS)) {
    // The spending strategy picker sits in the Budget and Market panel, as "Strategy".
    const select =
      id === "spending"
        ? within(screen.getByRole("group", { name: label, hidden: true })).getByLabelText(
            "Strategy",
            { selector: "select" },
          )
        : screen.getByLabelText(label, { selector: "select" });
    const values = [...select.querySelectorAll("option")].map((o) => o.value);
    expect(values.length, id).toBeGreaterThan(1);
    const entries = STRATEGY_GLOSSARY[id as keyof typeof STRATEGY_GLOSSARY] as Record<
      string,
      { definition: string }
    >;
    for (const v of values) {
      expect(entries[v]?.definition.length ?? 0, `${id}.${v}`).toBeGreaterThan(40);
    }
    // And nothing in the glossary names an option the picker no longer has.
    expect(Object.keys(entries).sort(), id).toEqual([...values].sort());
  }
  expect(GLOSSARY_PICKERS.map((p) => p.id)).toEqual([
    ...Object.keys(PICKER_LABELS),
    "switches",
    "dollars",
  ]);
  // The Dollars toggle (radios, not a select): both options are defined.
  expect(screen.getByLabelText("Nominal")).toBeInTheDocument();
  expect(screen.getByLabelText(/^Real \(start-year/)).toBeInTheDocument();
  expect(Object.keys(STRATEGY_GLOSSARY.dollars).sort()).toEqual(["nominal", "real"]);
  expect(STRATEGY_GLOSSARY.dollars.real.definition).toContain("start year");
});

test("the glossary opens from the bar, lists every option, marks the selected one and closes", async () => {
  openPage();
  await expandStrategyBar();
  const opener = screen.getByRole("button", { name: "What do these mean?" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Strategy glossary" });
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(dialog).toHaveFocus();
  for (const { heading, options } of GLOSSARY_PICKERS) {
    const section = within(dialog).getByRole("region", { name: heading });
    expect(within(section).getAllByRole("term")).toHaveLength(options.length);
  }
  // The defaults are the selected options.
  const spending = within(dialog).getByRole("region", { name: "Spending strategy" });
  expect(within(spending).getAllByText("Selected")).toHaveLength(1);
  expect(within(spending).getByText("Selected").closest("dt")).toHaveTextContent("Fixed");

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Strategy glossary" })).toBeNull();
  expect(opener).toHaveFocus();

  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Strategy glossary" })).toBeNull();
});

test("Tab stays inside the open glossary", async () => {
  openPage();
  await expandStrategyBar();
  fireEvent.click(screen.getByRole("button", { name: "What do these mean?" }));
  const dialog = screen.getByRole("dialog", { name: "Strategy glossary" });
  const close = within(dialog).getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.keyDown(close, { key: "Tab" });
  expect(close).toHaveFocus(); // the only control: focus wraps to itself
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(close).toHaveFocus();
});
