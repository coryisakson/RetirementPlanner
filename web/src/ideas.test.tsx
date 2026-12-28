// Results-pages review slice P-S7: the Levers and Recommendations tabs are one "Ideas" tab with
// two sections, quick (one change at a time) and full (best overall plan). The old tab ids still
// open their section. Every lever tool follows one save rule (a saved version's run is stored),
// and the recommendation weights are steppers in words, folded behind the preset's name.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage, { OUTPUT_TABS } from "./ProjectionPage";
import { weightWord } from "./RecommendationsPanel";
import { EarlyClaimPanel, LeverPanel, saveRuleText } from "./StrategyViews";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

let scrolled: string[] = [];
beforeEach(() => {
  scrolled = [];
  window.localStorage.setItem("rp.navInputs", "0");
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (n: ReactNode) =>
  render(<QueryClientProvider client={client()}>{n}</QueryClientProvider>);

function openPage(hash: string) {
  window.history.replaceState(null, "", `/#/plans/1${hash}`);
  return wrap(<ProjectionPage planId={1} />);
}

const selected = () =>
  screen
    .getAllByRole("tab")
    .filter((t) => t.getAttribute("aria-selected") === "true")
    .map((t) => t.getAttribute("aria-controls"));

const posts = (server: ReturnType<typeof fakeServer>, url: string) =>
  server.fetchMock.mock.calls.filter(
    ([u, init]) => String(u) === url && (init as RequestInit | undefined)?.method === "POST",
  );

test("one Ideas tab replaces Levers and Recommendations, first in Improve", () => {
  const ids = OUTPUT_TABS.map((t) => t.id as string);
  expect(ids).not.toContain("levers");
  expect(ids).not.toContain("recommendations");
  // P-S9: the Improve group is Ideas, then Roth conversions.
  expect(ids.indexOf("roth")).toBe(ids.indexOf("ideas") + 1);
  expect(OUTPUT_TABS.find((t) => t.id === "ideas")!.label).toBe("Ideas");
});

test("Ideas opens with its answer, then the quick section, then the full one", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=ideas");
  await screen.findByRole("region", { name: "Recommendations panel" });
  const panel = document.getElementById("output-panel-ideas")!;
  expect(panel.querySelector("p, h3")).toHaveClass("page-answer");
  const quick = document.getElementById("ideas-quick")!;
  const full = document.getElementById("ideas-full")!;
  expect(within(quick).getAllByRole("heading", { level: 3 })[0]).toHaveTextContent(
    "Quick: one change at a time",
  );
  expect(within(full).getAllByRole("heading", { level: 3 })[0]).toHaveTextContent(
    "Full: best overall plan",
  );
  expect(quick.compareDocumentPosition(full) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(quick).getByRole("region", { name: "Lever analysis" })).toBeInTheDocument();
  expect(
    within(quick).getByRole("region", { name: "Claim at 62 and reinvest comparison" }),
  ).toBeInTheDocument();
  expect(within(full).getByRole("region", { name: "Recommendations panel" })).toBeInTheDocument();
});

test.each([
  ["levers", "ideas-quick"],
  ["recommendations", "ideas-full"],
])("an old ?out=%s link opens Ideas at its section", async (old, section) => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage(`?out=${old}`);
  await screen.findByRole("region", { name: "Lever analysis" });
  expect(selected()).toEqual(["output-panel-ideas"]);
  expect(window.location.hash).toBe("#/plans/1?out=ideas");
  await waitFor(() => expect(scrolled).toContain(section));
});

test("the issues fly-out's recommendations link opens the full section", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=projection");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  window.location.hash = "#/plans/1?out=recommendations";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await waitFor(() => expect(selected()).toEqual(["output-panel-ideas"]));
  await waitFor(() => expect(scrolled).toContain("ideas-full"));
});

test("every lever tool states the same save rule", () => {
  fakeServer();
  const saved = { planId: 1, version: 2 };
  const { container } = wrap(
    <>
      <LeverPanel scenario={SAMPLE} saved={saved} />
      <EarlyClaimPanel scenario={SAMPLE} saved={saved} />
    </>,
  );
  const rule = saveRuleText(saved);
  expect(rule).toBe("Runs saved version 2; the result is stored with its inputs.");
  const notes = [...container.querySelectorAll(".actions > .muted")].map((n) => n.textContent);
  expect(notes).toEqual([rule, rule]);
  expect(saveRuleText(null)).toBe("Runs the unsaved edits; save a version to store the result.");
});

test("the early-claim compare of a saved version is stored; unsaved edits are not", async () => {
  const server = fakeServer();
  const { unmount } = wrap(<EarlyClaimPanel scenario={SAMPLE} saved={{ planId: 1, version: 2 }} />);
  fireEvent.click(screen.getByRole("button", { name: /Compare: claim at 62/ }));
  await screen.findByTestId("early-claim-breakeven");
  expect(posts(server, "/api/plans/1/versions/2/early-claim")).toHaveLength(1);
  expect(posts(server, "/api/strategies/early-claim-compare")).toHaveLength(0);
  unmount();

  wrap(<EarlyClaimPanel scenario={SAMPLE} saved={null} />);
  fireEvent.click(screen.getByRole("button", { name: /Compare: claim at 62/ }));
  await screen.findByTestId("early-claim-breakeven");
  expect(posts(server, "/api/strategies/early-claim-compare")).toHaveLength(1);
});

test("weights are steppers in words, folded behind the preset's name", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  openPage("?out=ideas");
  const fold = await screen.findByTestId("weights-fold");
  expect(fold.tagName).toBe("DETAILS");
  expect(fold).not.toHaveAttribute("open");
  expect(fold.querySelector(":scope > summary")).toHaveTextContent(
    "What matters most to you: Balanced (change)",
  );
  // No free-number weight boxes; the path count sits under Advanced.
  const weights = within(fold).getByRole("group", { name: "Recommendation weights" });
  expect(within(weights).queryAllByRole("spinbutton")).toHaveLength(1); // the success-rate floor
  const advanced = screen.getByTestId("recommend-advanced");
  expect(
    within(advanced).getByLabelText("Market paths per option (more = slower)"),
  ).toBeInTheDocument();

  const success = within(weights).getByRole("group", { name: "Success rate" });
  expect(success).toHaveTextContent("Some");
  fireEvent.click(within(success).getByRole("button", { name: "More: Success rate" }));
  expect(success).toHaveTextContent("More");
  fireEvent.click(within(success).getByRole("button", { name: "More: Success rate" }));
  expect(success).toHaveTextContent("A lot");
  expect(within(success).getByRole("button", { name: "More: Success rate" })).toBeDisabled();
  // An edited weight leaves the preset.
  expect(fold.querySelector(":scope > summary")).toHaveTextContent("Custom (change)");
  for (let i = 0; i < 3; i++)
    fireEvent.click(within(success).getByRole("button", { name: "Less: Success rate" }));
  expect(success).toHaveTextContent("A little");
});

test("the last weight above 0 cannot go to 0", async () => {
  fakeServer().addPlan("Our plan", {
    ...SAMPLE,
    recommendation: {
      preset: null,
      weights: { spending: "0.5", success: "0", stability: "0", heirs: "0", worst_case: "0" },
      min_success_rate: null,
      paths: 100,
    },
  });
  openPage("?out=ideas");
  const spending = await screen.findByRole("group", { name: "Lifetime after-tax spending" });
  expect(spending).toHaveTextContent("A little");
  expect(
    within(spending).getByRole("button", { name: "Less: Lifetime after-tax spending" }),
  ).toBeDisabled();
  const heirs = screen.getByRole("group", { name: "Value to heirs" });
  expect(within(heirs).getByRole("button", { name: "Less: Value to heirs" })).toBeDisabled();
  fireEvent.click(within(heirs).getByRole("button", { name: "More: Value to heirs" }));
  // With two weights above 0, either can go back to 0.
  expect(
    within(spending).getByRole("button", { name: "Less: Lifetime after-tax spending" }),
  ).toBeEnabled();
});

test("a weight off the steps shows as itself", () => {
  expect(weightWord("0")).toBe("Ignore");
  expect(weightWord("1.0")).toBe("Some");
  expect(weightWord("5")).toBe("Custom (5)");
});
