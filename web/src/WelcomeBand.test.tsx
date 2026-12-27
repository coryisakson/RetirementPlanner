import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import PlansPage from "./PlansPage";
import css from "./styles.css?raw";
import { fakeServer, type FakeServer } from "./testServer";
import WelcomeBand, { greeting } from "./WelcomeBand";

afterEach(() => vi.restoreAllMocks());

function renderPage(onOpen = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PlansPage onOpen={onOpen} />
    </QueryClientProvider>,
  );
  return onOpen;
}

function patch(server: FakeServer, id: number, changes: Record<string, unknown>) {
  Object.assign(server.plans.get(id)!.detail, changes);
}

const at = (h: number, m: number) => new Date(2026, 11, 27, h, m);

test("AC-5: the greeting follows the browser's local hour at each boundary", () => {
  expect(greeting(at(4, 59))).toBe("Good evening");
  expect(greeting(at(5, 0))).toBe("Good morning");
  expect(greeting(at(11, 59))).toBe("Good morning");
  expect(greeting(at(12, 0))).toBe("Good afternoon");
  expect(greeting(at(17, 59))).toBe("Good afternoon");
  expect(greeting(at(18, 0))).toBe("Good evening");
  expect(greeting(at(0, 0))).toBe("Good evening");
});

test("AC-2/6: the band headline is an h2, and the illustration is hidden inline SVG", () => {
  const { container } = render(<WelcomeBand state="returning" now={at(9, 0)} />);
  const band = screen.getByRole("region", {
    name: "Welcome back. Your plans are right where you left them.",
  });
  expect(within(band).getByRole("heading", { level: 2 })).toHaveTextContent(
    "Welcome back. Your plans are right where you left them.",
  );
  expect(band).toHaveTextContent("Good morning");
  expect(band).toHaveTextContent("Everything stays on your own server.");
  const svgs = container.querySelectorAll("svg");
  expect(svgs.length).toBeGreaterThan(0);
  for (const svg of svgs) {
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
  }
  expect(container.querySelector("img, image, use")).toBeNull();
});

test("AC-8: first visit and all-archived change the band copy", () => {
  const { unmount } = render(<WelcomeBand state="first" now={at(9, 0)} />);
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
    "Let’s sketch your retirement, one year at a time.",
  );
  expect(screen.getByText(/which choices leave the most for you and your family/)).toBeVisible();
  expect(screen.getByText("Welcome")).toBeInTheDocument();
  unmount();
  render(<WelcomeBand state="archived" now={at(20, 0)} />);
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
    "Welcome back. All your plans are tucked away in the archive.",
  );
  expect(screen.getByText("Good evening")).toBeInTheDocument();
});

test("AC-6/8: the page has one h2, the band, in every state", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  const h2s = screen.getAllByRole("heading", { level: 2 });
  expect(h2s).toHaveLength(1);
  expect(h2s[0]).toHaveTextContent("Welcome back. Your plans are right where you left them.");
  expect(screen.getByRole("heading", { level: 3, name: "Your plans (1)" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Plans" })).toBeNull();
});

test("AC-8: while loading, the band is already there with the loading text below it", () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  renderPage();
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
    "Welcome to your retirement plans.",
  );
  expect(screen.getByText("Loading plans…")).toBeInTheDocument();
});

test("first visit: the band greets, and the get-started card sits below it", async () => {
  fakeServer();
  renderPage();
  expect(
    await screen.findByRole("heading", {
      level: 2,
      name: "Let’s sketch your retirement, one year at a time.",
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Get started" })).toBeInTheDocument();
});

test("Try a what-if copies the resumed plan and opens the copy", async () => {
  const server = fakeServer();
  server.addPlan("Baseline");
  const onOpen = renderPage();
  const card = await screen.findByRole("region", { name: "Pick up where you left off" });
  const whatIf = within(card).getByRole("button", { name: "Try a what-if: copy Baseline" });
  expect(whatIf).toHaveClass("secondary");
  expect(whatIf).toHaveTextContent("Try a what-if");
  fireEvent.click(whatIf);
  const name = within(card).getByLabelText("Name for the new plan");
  expect(name).toHaveValue("Copy of Baseline");
  fireEvent.click(within(card).getByRole("button", { name: "Create copy" }));
  await vi.waitFor(() => expect(onOpen).toHaveBeenCalledWith(2));
  expect(server.plans.get(2)!.detail.name).toBe("Copy of Baseline");
  expect(server.plans.get(1)!.scenarios.size).toBe(1); // nothing written to the source
});

test("no what-if when the resumed plan has no saved version", async () => {
  const server = fakeServer();
  server.addPlan("Empty");
  patch(server, 1, { latest_version: null, version_count: 0 });
  renderPage();
  const card = await screen.findByRole("region", { name: "Pick up where you left off" });
  expect(within(card).queryByRole("button", { name: /what-if/ })).toBeNull();
});

test("the secondary links sit at the bottom as prompts; Compare needs two active plans", async () => {
  const server = fakeServer();
  server.addPlan("Only");
  server.addPlan("Put away");
  patch(server, 2, { archived: true }); // Compare lists active plans only

  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <PlansPage onOpen={vi.fn()} />
    </QueryClientProvider>,
  );
  await screen.findByRole("table", { name: "Plans" });
  const nav = screen.getByRole("navigation", { name: "More to explore" });
  expect(within(nav).getByRole("link", { name: "Places you might live" })).toHaveAttribute(
    "href",
    "#/locations",
  );
  expect(within(nav).queryByRole("link", { name: /compare/i })).toBeNull();
  // The prompts come after the list and Other ways to start.
  const other = screen.getByText("Other ways to start").closest("details")!;
  expect(other.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  unmount();

  server.addPlan("Second");
  renderPage();
  await screen.findByRole("table", { name: "Plans" });
  expect(
    within(screen.getByRole("navigation", { name: "More to explore" })).getByRole("link", {
      name: "Compare plans side by side",
    }),
  ).toHaveAttribute("href", "#/compare");
});

test("AC-4: the most recent row carries the coral edge only with its pill; unsaved keeps ⚠", async () => {
  const server = fakeServer();
  server.addPlan("Older");
  server.addPlan("Newer");
  patch(server, 1, { has_draft: true, updated_at: "2020-01-01T00:00:00Z" });
  renderPage();
  const t = await screen.findByRole("table", { name: "Plans" });
  const newer = within(t).getByRole("link", { name: "Newer" }).closest("tr")!;
  const older = within(t).getByRole("link", { name: "Older" }).closest("tr")!;
  expect(newer).toHaveClass("recent");
  expect(within(newer).getByText("Most recent")).toHaveClass("badge", "recent");
  expect(older).not.toHaveClass("recent");
  const warn = within(older).getByText("Unsaved changes").closest(".badge")!;
  expect(warn).toHaveClass("warn");
  expect(warn).toHaveTextContent("⚠ Unsaved changes");
  expect(warn.querySelector("[aria-hidden='true']")).toHaveTextContent("⚠");
});

// --- styles.css: home tokens, contrast and scope ----------------------------------------

/** The declarations of the first rule whose selector is exactly `selector`. */
function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("\n}", start));
}

function tokens(from = block(".home")): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of from.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)) out[m[1]] = m[2];
  return out;
}

/** WCAG 2.x relative luminance and contrast ratio, from the published formula. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("the contrast helper matches known WCAG values", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
});

test("AC-3: home text pairs are at least 4.5:1 and the coral edge at least 3:1", () => {
  // Every value is read from styles.css, so a token change anywhere is re-measured here.
  const t = { ...tokens(block(":root")), ...tokens() };
  const warnInk = block(".home .badge.warn").match(/color: (#[0-9a-f]{6})/)?.[1];
  const text: [string, string | undefined, string | undefined][] = [
    ["eyebrow on band", t["--home-accent"], t["--home-hero-bg"]],
    ["accent text on white", t["--home-accent"], "#ffffff"],
    ["headline on band", t["--fg"], t["--home-hero-bg"]],
    ["sub line on band", t["--fg-muted"], t["--home-hero-bg"]],
    ["Most recent pill", t["--home-accent"], t["--home-pill"]],
    ["table header text", t["--fg-muted"], t["--home-head-bg"]],
    ["prompt icon", t["--home-teal"], "#ffffff"],
    ["Unsaved changes pill", warnInk, t["--bg-warn"]],
    ["Archived pill", t["--fg-muted"], t["--bg-muted"]],
    ["links on white", t["--color-link"], "#ffffff"],
    ["Continue button", "#ffffff", t["--color-action"]],
  ];
  for (const [what, fg, bg] of text) {
    expect(fg, what).toMatch(/^#/);
    expect(bg, what).toMatch(/^#/);
    expect(contrast(fg!, bg!), what).toBeGreaterThanOrEqual(4.5);
  }
  expect(contrast(t["--home-accent-soft"], "#ffffff")).toBeGreaterThanOrEqual(3);
});

test("AC-1/11: home tokens live under .home, not :root, and the page stays white", () => {
  expect(Object.keys(tokens())).toEqual(
    expect.arrayContaining(["--home-hero-bg", "--home-accent", "--home-pill", "--home-head-bg"]),
  );
  for (const root of css.split("\n:root {").slice(1)) {
    expect(root.slice(0, root.indexOf("\n}"))).not.toMatch(/--home-/);
  }
  expect(block(".home")).toMatch(/background: #fff;/);
});

test("AC-2/10: home styles fetch nothing and do not animate", () => {
  const start = css.indexOf("/* --- home page");
  expect(start).toBeGreaterThan(-1);
  const end = css.indexOf("/* --- end home page", start);
  expect(end).toBeGreaterThan(start);
  const home = css.slice(start, end);
  expect(home).not.toMatch(/url\(|@import|@font-face/);
  expect(home).not.toMatch(/animation|transition/);
  expect(css).not.toMatch(/@import|@font-face/);
});

test("AC-13: the dark values are recorded for a future app-wide theme, not shipped", () => {
  expect(css).toMatch(/Dark values for a future app-wide theme/);
  expect(css).not.toMatch(/prefers-color-scheme/);
});
