import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ProjectionResult } from "./api";
import OverviewHeader, { type OverviewHeaderProps } from "./OverviewHeader";
import css from "./styles.css?raw";
import { RESULT } from "./testFixtures";

// Synthetic figures only.
const FUNDED: ProjectionResult = {
  ...RESULT,
  summary: {
    ...RESULT.summary,
    shortfall_years: [],
    net_to_heirs: "900000.00",
    net_to_heirs_real: "700000.00",
  },
};

function props(patch: Partial<OverviewHeaderProps> = {}): OverviewHeaderProps {
  return {
    result: FUNDED,
    real: false,
    status: "updated",
    dirty: false,
    issues: 0,
    onOpenIssues: () => {},
    ...patch,
  };
}

const banner = () => screen.getByRole("region", { name: "Plan overview" });

test("shows the headline figures of the live projection with full names", () => {
  render(<OverviewHeader {...props()} />);
  const b = within(banner());
  expect(b.getByLabelText("Net to heirs, nominal dollars")).toHaveTextContent("$900,000");
  expect(b.getByLabelText("Ending balance, nominal dollars")).toHaveTextContent("$420,500");
  expect(
    b.getByLabelText(/^Lifetime income tax \(federal \+ state\), nominal dollars/),
  ).toHaveTextContent("$24,580");
  expect(b.getByLabelText("Funded state")).toHaveTextContent("Funded through 2027");
  expect(b.getByText("Updated")).toBeInTheDocument();
  expect(b.getByText("Saved")).toBeInTheDocument();
});

test("the real toggle switches the figures to real dollars and says so", () => {
  render(<OverviewHeader {...props({ real: true })} />);
  const b = within(banner());
  expect(b.getByLabelText("Net to heirs, real (start-year) dollars")).toHaveTextContent("$700,000");
  expect(b.getByLabelText("Ending balance, real (start-year) dollars")).toHaveTextContent(
    "$410,244",
  );
});

test("shows Calculating... while the projection runs and Error when it failed", () => {
  const { rerender } = render(<OverviewHeader {...props({ status: "calculating" })} />);
  expect(within(banner()).getByText("Calculating...")).toBeInTheDocument();
  rerender(<OverviewHeader {...props({ status: "error" })} />);
  expect(within(banner()).getByText("Error")).toBeInTheDocument();
});

test("shows the shortfall in years, and unsaved changes", () => {
  render(<OverviewHeader {...props({ result: RESULT, dirty: true })} />);
  const b = within(banner());
  expect(b.getByLabelText("Funded state")).toHaveTextContent("Shortfall from ");
  expect(b.getByText("Unsaved changes")).toBeInTheDocument();
});

test("placeholders without a result", () => {
  render(<OverviewHeader {...props({ result: null })} />);
  const b = within(banner());
  expect(b.getByLabelText("Net to heirs, nominal dollars")).toHaveTextContent("-");
  expect(
    b.getByLabelText("Lifetime income tax (federal + state), nominal dollars"),
  ).toHaveTextContent("-");
  expect(b.getByLabelText("Funded state")).toHaveTextContent("-");
});

test("the issues button opens the first issue", () => {
  const onOpenIssues = vi.fn();
  render(<OverviewHeader {...props({ issues: 3, onOpenIssues })} />);
  fireEvent.click(
    within(banner()).getByRole("button", { name: "3 issues to review, open the first" }),
  );
  expect(onOpenIssues).toHaveBeenCalledTimes(1);
});

test("has no collapse button: metrics are at the left, issues and save status sit at the right", () => {
  render(<OverviewHeader {...props({ issues: 2, dirty: true })} />);
  const b = within(banner());
  expect(b.queryByRole("button", { name: /overview/i })).not.toBeInTheDocument();
  const metrics = banner().querySelector(".ov-metrics")!;
  expect(
    within(metrics as HTMLElement).getByLabelText("Net to heirs, nominal dollars"),
  ).toBeVisible();
  expect(metrics.querySelectorAll(".ov-metric")).toHaveLength(3);
  expect(within(banner()).getByLabelText("Funded state")).toBe(
    banner().querySelector(".ov-funded"),
  );
  const end = banner().querySelector(".ov-end")!;
  expect(within(end as HTMLElement).getByRole("button", { name: /2 issues/ })).toBeVisible();
  expect(within(end as HTMLElement).getByText("Unsaved changes")).toBeVisible();
  expect(within(end as HTMLElement).getByText("Updated")).toBeVisible();
  // Order in the bar: metrics, then the right-hand group.
  expect(metrics.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("Re-run shows only when the last run errored or the result is stale", () => {
  const onRerun = vi.fn();
  const { rerender } = render(<OverviewHeader {...props({ onRerun })} />);
  const end = () => banner().querySelector(".ov-end") as HTMLElement;
  expect(within(end()).queryByRole("button", { name: "Re-run" })).toBeNull();
  rerender(<OverviewHeader {...props({ onRerun, status: "error" })} />);
  fireEvent.click(within(end()).getByRole("button", { name: "Re-run" }));
  expect(onRerun).toHaveBeenCalledTimes(1);
  rerender(<OverviewHeader {...props({ onRerun, stale: true })} />);
  expect(within(end()).getByRole("button", { name: "Re-run" })).toBeEnabled();
  // While the rerun is in flight the button is still there but cannot be pressed twice.
  rerender(<OverviewHeader {...props({ onRerun, stale: true, status: "calculating" })} />);
  expect(within(end()).getByRole("button", { name: "Re-run" })).toBeDisabled();
});

// jsdom does no layout, so the layout contract is checked on the class structure and the base rules.
test("the three metrics come first, then the funded block, then the status group", () => {
  const { container } = render(<OverviewHeader {...props()} />);
  const metrics = container.querySelector(".ov-metrics")!;
  const blocks = Array.from(metrics.children);
  expect(blocks).toHaveLength(3);
  expect(blocks.every((b) => b.classList.contains("ov-metric"))).toBe(true);
  const funded = metrics.nextElementSibling;
  expect(funded?.classList.contains("ov-funded")).toBe(true);
  expect(funded?.nextElementSibling?.classList.contains("ov-end")).toBe(true);
});

test("metrics sit flush left, the funded text takes and centers the middle, and never clips", () => {
  const rule = (sel: string) =>
    new RegExp(`(?:^|\\n)${sel.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  expect(rule(".ov-metrics")).toMatch(/flex: 0 0 auto/);
  expect(rule(".ov-metrics")).toMatch(/justify-content: flex-start/);
  expect(rule(".ov-metric")).toMatch(/text-align: left/);
  expect(rule(".ov-funded")).toMatch(/flex: 1 1 auto/);
  expect(rule(".ov-funded")).toMatch(/text-align: center/);
  expect(rule(".ov-funded")).toMatch(/min-width: 0/);
  expect(rule(".ov-funded .ov-value")).toMatch(/white-space: nowrap/);
});

test("shows 'cached' next to Updated only for a cache hit, and not while calculating", () => {
  const { rerender } = render(<OverviewHeader {...props()} />);
  expect(within(banner()).queryByText(/cached/)).not.toBeInTheDocument();
  rerender(<OverviewHeader {...props({ cached: true })} />);
  const chip = banner().querySelector(".ov-chip") as HTMLElement;
  expect(chip).toHaveTextContent("Updated · cached");
  expect(chip).toHaveClass("updated", "cached");
  // One line: the chip is the same single element, nothing is added to the bar.
  expect(banner().querySelectorAll(".ov-chip")).toHaveLength(1);
  rerender(<OverviewHeader {...props({ cached: true, status: "calculating" })} />);
  expect(within(banner()).queryByText(/cached/)).not.toBeInTheDocument();
  rerender(<OverviewHeader {...props({ cached: true, status: "error" })} />);
  expect(within(banner()).queryByText(/cached/)).not.toBeInTheDocument();
});

test("Ending balance is omitted when it equals Net to heirs, and shown when it differs", () => {
  const same: ProjectionResult = {
    ...FUNDED,
    summary: {
      ...FUNDED.summary,
      net_to_heirs: "420500.00",
      ending_balance: "420500.00",
    },
  };
  const { rerender } = render(<OverviewHeader {...props({ result: same })} />);
  expect(banner().querySelectorAll(".ov-metric")).toHaveLength(2);
  expect(within(banner()).queryByLabelText(/^Ending balance/)).toBeNull();
  expect(within(banner()).getByLabelText(/^Net to heirs/)).toHaveTextContent("$420,500");
  rerender(<OverviewHeader {...props()} />);
  expect(banner().querySelectorAll(".ov-metric")).toHaveLength(3);
  expect(within(banner()).getByLabelText(/^Ending balance/)).toHaveTextContent("$420,500");
});

test("every metric has an accessible name, and Funded through explains itself", () => {
  render(<OverviewHeader {...props({ issues: 2 })} />);
  for (const m of banner().querySelectorAll(".ov-metric, .ov-funded")) {
    expect(m.getAttribute("aria-label")).toBeTruthy();
  }
  const funded = within(banner()).getByLabelText("Funded state");
  const note = document.getElementById(funded.getAttribute("aria-describedby")!)!;
  expect(note).toHaveTextContent("No projected year through 2027 has a spending shortfall.");
  expect(within(banner()).getByRole("button", { name: /2 issues to review/ })).toBeVisible();
});

test("phone header stacks into grid rows and every offset follows --overview-h", () => {
  // jsdom has no layout, so this pins the rules; the 390px and 375px fit was a browser check.
  const phone = /@media \(max-width: 640px\) \{\s*:root \{\s*--overview-h: ([\d.]+)rem;/.exec(css);
  expect(phone).not.toBeNull();
  expect(Number(phone![1])).toBeGreaterThan(3.25 * 1.5);
  const at = css.indexOf("--overview-h: 7rem");
  const after = css.slice(at);
  expect(after).toMatch(
    /\.overview-header \{[^}]*grid-template-areas: "metrics metrics" "funded funded" "menu end"/,
  );
  expect(after).toMatch(/\.ov-end \{[^}]*grid-area: end/);
  // Phone rules come after every base rule they override.
  expect(css.lastIndexOf("\n.ov-end {", at)).toBeGreaterThan(-1);
  expect(css.indexOf("\n.ov-end {")).toBeLessThan(at);
  expect(css.indexOf("\n.ov-metric {")).toBeLessThan(at);
  expect(css).not.toMatch(/height: 3\.25rem/);
});

test("label and chip type sizes, and the narrow-width hide order", () => {
  const rule = (sel: string) =>
    new RegExp(`(?:^|\\n)\\s*${sel.replace(/\./g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const rem = (r: string) => Number(/font-size: ([\d.]+)rem/.exec(r)?.[1]);
  expect(rem(rule(".ov-label"))).toBeGreaterThanOrEqual(0.75);
  expect(rem(rule(".ov-chip.cached"))).toBeGreaterThanOrEqual(0.7);
  // Duplicates (the ending balance) hide at 980px; the lifetime tax is never hidden by position.
  expect(css).toMatch(/max-width: 980px\) \{[^}]*\.ov-metrics > \.ov-secondary \{\s*display: none/);
  expect(css).not.toMatch(/\.ov-metric:nth-child\(3\)/);
});

test("a running background job is named in the header, outside the Menu drawer", () => {
  const { rerender } = render(<OverviewHeader {...props()} />);
  expect(screen.queryByTestId("ov-job")).toBeNull();
  rerender(<OverviewHeader {...props({ jobs: ["Monte Carlo", "Optimizer"] })} />);
  expect(within(banner()).getByTestId("ov-job")).toHaveTextContent(
    "Monte Carlo, Optimizer running",
  );
});
