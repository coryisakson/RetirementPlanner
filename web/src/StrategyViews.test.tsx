import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountPlan, Scenario } from "./api";
import { accountLabel, seriesFor, SERIES_COLORS } from "./BalanceChart";
import ProjectionPage from "./ProjectionPage";
import StrategyPanel from "./StrategyPanel";
import { SAMPLE } from "./testFixtures";
import { expandStrategyBar, fakeServer, legacyLanding, openTab } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

const k401 = (id: string, name: string, employer: string, owner = "taxpayer"): AccountPlan => ({
  account: { kind: "employer_plan", id, name, owner, employer },
  asset_mix: { stocks: "1" },
});

test("account labels show owner, account and employer", () => {
  const owners = { taxpayer: "Cory", spouse: "Dana" };
  expect(accountLabel("k", undefined, k401("k", "401k", "Leidos"), owners)).toBe(
    "Cory 401k - Leidos",
  );
  // the owner's name is not repeated, and a nameless account falls back to its kind
  expect(accountLabel("k", undefined, k401("k", "Cory old 401k", "SAIC"), owners)).toBe(
    "Cory old 401k - SAIC",
  );
  expect(
    accountLabel(
      "r",
      { name: "", owner: "spouse", kind: "roth_ira", employer: "" },
      undefined,
      owners,
    ),
  ).toBe("Dana Roth IRA");
  expect(accountLabel("x", undefined, k401("x", "401k", "", "spouse"), {})).toBe("Spouse 401k");
});

test("series by account keep their colors; by type groups accounts of a kind", () => {
  const plans = [k401("a", "401k", "Leidos"), k401("b", "old 401k", "SAIC"), SAMPLE.accounts[0]];
  const owners = { taxpayer: "Cory" };
  const byAccount = seriesFor(["a", "b", "brokerage"], "account", {}, plans, owners);
  expect(byAccount.map((s) => s.label)).toEqual([
    "Cory 401k - Leidos",
    "Cory old 401k - SAIC",
    "Cory Joint brokerage",
  ]);
  expect(byAccount.map((s) => s.color)).toEqual(SERIES_COLORS.slice(0, 3));
  const byType = seriesFor(["a", "b", "brokerage"], "type", {}, plans, owners);
  expect(byType.map((s) => [s.label, s.members])).toEqual([
    ["Brokerage (taxable)", ["brokerage"]],
    ["401(k) / 403(b) / 457(b)", ["a", "b"]],
  ]);
  const many = Array.from({ length: 10 }, (_, i) => k401(`p${i}`, `Plan ${i}`, ""));
  const folded = seriesFor(
    many.map((p) => p.account.id),
    "account",
    {},
    many,
    owners,
  );
  expect(folded).toHaveLength(SERIES_COLORS.length);
  expect(folded.at(-1)).toMatchObject({ label: "Other accounts", members: ["p7", "p8", "p9"] });
});

function PanelHarness({ onChange }: { onChange: (s: Scenario) => void }) {
  const [s, setS] = useState<Scenario>(SAMPLE);
  return (
    <StrategyPanel
      scenario={s}
      onChange={(next) => {
        setS(next);
        onChange(next);
      }}
    />
  );
}

test("strategy picker edits the scenario's strategy section", () => {
  const changes: Scenario[] = [];
  render(<PanelHarness onChange={(s) => changes.push(s)} />);
  const panel = screen.getByRole("group", { name: "Strategy" });
  expect(within(panel).getByLabelText("Withdrawal policy")).toHaveValue("baseline");
  fireEvent.change(within(panel).getByLabelText("Withdrawal policy"), {
    target: { value: "bracket_fill" },
  });
  fireEvent.change(within(panel).getByLabelText("Fill pre-tax up to"), {
    target: { value: "bracket_22" },
  });
  fireEvent.change(within(panel).getByLabelText("Roth conversions"), {
    target: { value: "fill_to_threshold" },
  });
  fireEvent.click(within(panel).getByLabelText("Harvest gains in the 0% bracket"));
  const last = changes.at(-1)!.strategy!;
  expect(last.withdrawal).toMatchObject({ kind: "bracket_fill", ceiling: "bracket_22" });
  expect(last.roth_conversion.kind).toBe("fill_to_threshold");
  expect(within(panel).getByLabelText("Threshold")).toHaveValue("irmaa_tier_1");
  expect(last.ltcg_harvest).toBe(true);
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
}

test("results show the waterfall, RMD threshold, legend; levers run and store", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  renderPage();
  await expandStrategyBar();
  fireEvent.click(await screen.findByRole("button", { name: "Run projection" }));
  await screen.findByRole("table", { name: /Year-by-year projection/ });

  expect(screen.getByLabelText("Chart legend")).toHaveTextContent("Taxpayer Joint brokerage");
  fireEvent.click(screen.getByLabelText("By type"));
  expect(screen.getByLabelText("Chart legend")).toHaveTextContent("Brokerage (taxable)");

  openTab("Income waterfall");
  expect(screen.getByTestId("rmd-threshold")).toHaveTextContent("$1,328,843");
  expect(screen.getByTestId("rmd-threshold-year")).toHaveTextContent("2043");
  const waterfall = screen.getByRole("table", { name: "Income waterfall 2026" });
  expect(waterfall).toHaveTextContent("Taxable income (line 15)");
  expect(waterfall).toHaveTextContent("$105,100");
  expect(screen.getByRole("table", { name: "Thresholds near the household" })).toHaveTextContent(
    "nearest",
  );

  openTab("Levers");
  fireEvent.click(screen.getByRole("button", { name: "Analyze levers" }));
  expect(await screen.findByTestId("lever-recommendation")).toHaveTextContent(
    "Runner-up: 401(k) bridge: pre-tax first",
  );
  expect(screen.getByRole("table", { name: "Levers ranked" })).toHaveTextContent("recommended");
  expect(screen.getByLabelText("Levers not run")).toHaveTextContent("no charitable giving");
  // A saved, unchanged version is analyzed through the plan endpoint (stored server-side).
  const posted = server.fetchMock.mock.calls.filter(
    ([u, init]) =>
      String(u) === "/api/plans/1/versions/1/levers" &&
      (init as RequestInit | undefined)?.method === "POST",
  );
  expect(posted).toHaveLength(1);

  openTab("Comparison");
  fireEvent.click(screen.getByRole("button", { name: "Compare strategies" }));
  const cmp = await screen.findByRole("table", { name: "Strategy comparison" });
  expect(cmp).toHaveTextContent("B: Proportional");
  expect(cmp).toHaveTextContent("lower score");
});
