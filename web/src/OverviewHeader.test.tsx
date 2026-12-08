import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ProjectionResult } from "./api";
import OverviewHeader, { type OverviewHeaderProps } from "./OverviewHeader";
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
  expect(b.getByLabelText("Lifetime federal tax, nominal dollars")).toHaveTextContent("$24,580");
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
  expect(b.getByLabelText("Funded state")).toHaveTextContent("Shortfall in 1 year");
  expect(b.getByText("Unsaved changes")).toBeInTheDocument();
});

test("placeholders without a result", () => {
  render(<OverviewHeader {...props({ result: null })} />);
  const b = within(banner());
  expect(b.getByLabelText("Net to heirs, nominal dollars")).toHaveTextContent("-");
  expect(b.getByLabelText("Lifetime federal tax, nominal dollars")).toHaveTextContent("-");
  expect(b.getByLabelText("Funded state")).toHaveTextContent("-");
});

test("the issues button opens the first issue", () => {
  const onOpenIssues = vi.fn();
  render(<OverviewHeader {...props({ issues: 3, onOpenIssues })} />);
  fireEvent.click(within(banner()).getByRole("button", { name: "3 issues, open the first" }));
  expect(onOpenIssues).toHaveBeenCalledTimes(1);
});

test("collapses to one line, remembered across a remount", () => {
  const first = render(<OverviewHeader {...props()} />);
  const toggle = within(banner()).getByRole("button", { name: "Collapse overview" });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(toggle);
  expect(banner()).toHaveClass("collapsed");
  // Never hidden: the status and the funded state stay.
  expect(within(banner()).getByText("Updated")).toBeVisible();
  expect(within(banner()).getByLabelText("Funded state")).toBeVisible();
  first.unmount();
  render(<OverviewHeader {...props()} />);
  expect(banner()).toHaveClass("collapsed");
  expect(within(banner()).getByRole("button", { name: "Expand overview" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});
