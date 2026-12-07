import { render } from "@testing-library/react";
import { cloneElement, type ReactElement } from "react";
import { expect, test, vi } from "vitest";
import type { EarlyClaimComparison } from "./api";
import EarlyClaimChart from "./EarlyClaimChart";
import { EARLY_CLAIM } from "./testFixtures";

// jsdom has no layout, so give the chart a fixed size instead of the measured one.
vi.mock("recharts", async (orig) => {
  const mod = await orig<typeof import("recharts")>();
  return {
    ...mod,
    ResponsiveContainer: ({ children }: { children: ReactElement }) =>
      cloneElement(children, { width: 600, height: 300 } as object),
  };
});

const LEGEND = "of which reinvested Social Security";

test("the chart draws three series, the third dashed, with the legend text", () => {
  const { container } = render(<EarlyClaimChart data={EARLY_CLAIM} real={false} />);
  const lines = container.querySelectorAll(".recharts-line");
  expect(lines).toHaveLength(3);
  const dashed = [...lines].filter((l) =>
    l.querySelector("path")?.getAttribute("stroke-dasharray"),
  );
  expect(dashed).toHaveLength(1);
  const legend = [...container.querySelectorAll(".recharts-legend-item-text")].map(
    (e) => e.textContent,
  );
  expect([...legend].sort()).toEqual(
    [EARLY_CLAIM.early.label, EARLY_CLAIM.baseline.label, LEGEND].sort(),
  );
});

test("the real toggle still draws all three series", () => {
  const { container } = render(<EarlyClaimChart data={EARLY_CLAIM} real={true} />);
  expect(container.querySelectorAll(".recharts-line")).toHaveLength(3);
});

test("all-zero or missing reinvested values do not crash the chart", () => {
  const zero: EarlyClaimComparison = {
    ...EARLY_CLAIM,
    years: EARLY_CLAIM.years.map((y) => ({
      ...y,
      early_reinvested: "0.00",
      early_reinvested_real: "0.00",
    })),
  };
  const missing: EarlyClaimComparison = {
    ...EARLY_CLAIM,
    years: EARLY_CLAIM.years.map((y) => ({
      ...y,
      early_reinvested: undefined,
      early_reinvested_real: undefined,
    })),
  };
  for (const data of [zero, missing]) {
    const { container, unmount } = render(<EarlyClaimChart data={data} real={false} />);
    expect(container.querySelectorAll(".recharts-line")).toHaveLength(3);
    unmount();
  }
});
