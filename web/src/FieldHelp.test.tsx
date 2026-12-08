import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import type { Scenario } from "./api";
import { HELP, HELP_EXEMPT } from "./help";
import ScenarioForm from "./ScenarioForm";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openTab, showHelp } from "./testServer";

// Synthetic household only.
function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return <ScenarioForm scenario={scenario} onChange={setScenario} />;
}

function open(initial: Scenario = SAMPLE) {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
}

beforeEach(legacyLanding);

/** Fields inside `scope` with neither a "?" beside them nor an exemption, by label text. */
function unhelped(scope: HTMLElement): string[] {
  const missing: string[] = [];
  for (const label of Array.from(scope.querySelectorAll("label.field, label.check"))) {
    if (!label.querySelector("input, select")) continue;
    const text = (label.textContent ?? "").trim();
    if (label.parentElement?.classList.contains("has-help")) continue;
    if (HELP_EXEMPT.includes(text)) continue;
    missing.push(text);
  }
  return missing;
}

test("a field's ? opens with the registry text, for a keyboard user", () => {
  open();
  const tip = showHelp(null, "Filing status");
  expect(tip).toHaveTextContent(HELP["filing_status"].short);
  expect(within(tip).getByRole("link", { name: "Source" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  // The "?" is not part of the field's label: the field is still found by its label text.
  expect(screen.getByLabelText("Filing status")).toBeInTheDocument();
});

test("each of these tabs opens with a How this works note", () => {
  open();
  for (const id of ["household", "accounts", "income", "spending"]) {
    const panel = document.getElementById(`input-panel-${id}`) as HTMLElement;
    expect(within(panel).getByText("How this works"), id).toBeInTheDocument();
  }
});

test("household, income and spending fields all have a ? or are exempt", () => {
  open();
  for (const id of ["household", "income", "spending"]) {
    const panel = document.getElementById(`input-panel-${id}`) as HTMLElement;
    expect(unhelped(panel), id).toEqual([]);
  }
});

test("every account type's drawer fields have a ? or are exempt", () => {
  open({ ...SAMPLE, accounts: [] });
  openTab("Accounts and 401(k)s");
  for (const kind of ["cash", "taxable", "traditional_ira", "roth_ira", "employer_plan", "hsa"]) {
    fireEvent.change(screen.getByLabelText("Add account"), { target: { value: kind } });
    const drawer = screen.getByRole("dialog");
    if (kind === "employer_plan") {
      for (const box of [
        "Plan allows after-tax (non-Roth) contributions",
        "Plan allows in-plan Roth conversion of after-tax money",
        "Plan allows Roth employer contributions",
      ])
        fireEvent.click(within(drawer).getByLabelText(box));
    }
    expect(unhelped(drawer), kind).toEqual([]);
  }
});
