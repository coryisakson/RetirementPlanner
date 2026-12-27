// Results-pages review slice P-S3: plain labels on results pages, one IRMAA tier numbering, no
// developer text on screen; the help keeps the technical names.
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { money } from "./format";
import { HELP } from "./help";
import InheritancePanel from "./InheritancePanel";
import {
  arrows,
  irmaaLimitLabel,
  measureLabel,
  roomText,
  thresholdLabel,
  withoutRepoPaths,
} from "./labels";
import { SourceText } from "./MonteCarloPanel";
import { WaterfallView } from "./StrategyViews";
import { RESULT } from "./testFixtures";
import type { ProjectionResult } from "./api";

/** Every non-test source file under src, as text. */
const SOURCES = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test*.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
});

test.each([
  "Minimize it: lever analysis",
  "Saves (tax + cliff)",
  "<th>IRMAA − ACA credit</th>",
  "Room left in the zone",
  "RMD alone over the zone",
  "Room (− = over)",
  "Pre-tax balance where the RMD alone is taxed",
  "Stay under IRMAA tier",
  "(no surcharge)",
  "Ending-value weight",
  "Budget (engine runs)",
  "Stay under a bracket top",
  "Pay conversion tax from cash/taxable",
  "Compare cap strategies",
  "Compare ACA cap strategies",
  "Pin for comparison",
  "Compare scenarios",
  "Monte Carlo (correlated lognormal)",
  '"Block bootstrap of history"',
  "Historical replay (every start year)",
  "Guardrails (Guyton-Klinger)",
  "Estate value passing to heirs",
  "Debts (mortgage)",
  "Heirs' income tax (inherited",
  "What matters (weights)",
  "Worst case (10th-percentile ending balance)",
  "Return paths per candidate",
  "Copy to new plan",
  "<span>ACA MAGI cap</span>",
  "Baseline order: cash, taxable",
  "Tax on pre-tax money left at the end",
  '"Cliff headroom"',
  '"Leftover spent"',
  '"Surplus spent"',
  "Roth conversions to IRMAA tier 1",
])("the old results label %j is gone from the app", (old) => {
  expect(Object.keys(SOURCES).length).toBeGreaterThan(50);
  const hits = Object.entries(SOURCES)
    .filter(([, text]) => (text as string).includes(old))
    .map(([file]) => file);
  expect(hits).toEqual([]);
});

test("IRMAA tiers use one numbering: tier 0 pays nothing, tier 1 is the first surcharge", () => {
  // The engine's limit "under tier N" allows surcharge tiers up to N - 1.
  expect(irmaaLimitLabel(1)).toBe("No Medicare surcharge");
  expect(irmaaLimitLabel(2)).toBe("Up to Medicare surcharge tier 1");
  expect(irmaaLimitLabel(5)).toBe("Up to Medicare surcharge tier 4");
  // The engine's threshold "IRMAA tier i -> i+1" is where tier i+1 starts.
  expect(thresholdLabel("IRMAA tier 0 -> 1 (joint, premiums 2033)")).toBe(
    "Medicare surcharge starts (sets 2033 premiums)",
  );
  expect(thresholdLabel("IRMAA tier 1 -> 2 (single, premiums 2040)")).toBe(
    "Medicare surcharge tier 2 starts (sets 2040 premiums)",
  );
  expect(thresholdLabel("IRMAA top tier (joint, premiums 2041)")).toBe(
    "Top Medicare surcharge tier (sets 2041 premiums)",
  );
});

test("engine threshold labels read in plain words; unknown labels pass through", () => {
  expect(thresholdLabel("ACA 400% FPL subsidy cliff")).toBe(
    "ACA subsidy limit (400% of poverty line)",
  );
  expect(thresholdLabel("ACA cap: 250% FPL less $5,000 buffer")).toBe(
    "Your ACA income limit (250% of poverty line less $5,000 buffer)",
  );
  expect(thresholdLabel("ACA Silver: 94%→87% at 150% FPL")).toBe(
    "ACA extra cost-sharing help ends (150% of poverty line)",
  );
  expect(thresholdLabel("Medicaid adult group 138% FPL")).toBe(
    "Medicaid income limit (138% of poverty line)",
  );
  expect(thresholdLabel("Tax-free zone: standard + senior deduction")).toBe(
    "Income you can have tax-free (your deductions)",
  );
  expect(thresholdLabel("Top of the 12% bracket")).toBe("Top of the 12% bracket");
  expect(measureLabel("ACA MAGI")).toBe("Income for the ACA test");
  expect(measureLabel("IRMAA MAGI")).toBe("Income for the Medicare surcharge test");
  expect(measureLabel("Medicaid MAGI")).toBe("Income for the Medicaid test");
  expect(measureLabel("taxable income")).toBe("taxable income");
});

test("room under a line says left or over, never a minus sign", () => {
  expect(roomText(39113, money)).toBe("$39,113 left");
  expect(roomText(-76530, money)).toBe("$76,530 over");
  expect(roomText(0, money)).toBe("$0 left");
});

test("the waterfall thresholds show plain names and room; the technical names sit in the math", () => {
  render(<WaterfallView rows={RESULT.rows} />);
  const table = screen.getByRole("table", { name: "Thresholds near the household" });
  expect(
    within(table).getByRole("rowheader", { name: /ACA subsidy limit \(400% of poverty line\)/ }),
  );
  expect(table).toHaveTextContent("Income for the ACA test");
  expect(table).toHaveTextContent("$2,600 left");
  expect(table).not.toHaveTextContent("FPL");
  expect(table).not.toHaveTextContent("−");
  expect(screen.getByText("Income you can have tax-free (your deductions)")).toBeInTheDocument();
  expect(screen.getByText("Tax-free room left")).toBeInTheDocument();
  expect(screen.getByText("RMD above the tax-free amount")).toBeInTheDocument();
  // Show the math keeps the engine's label and measure next to the rule id.
  const math = screen.getByText(/Show the math: rules behind these thresholds/).closest("details")!;
  expect(math).toHaveTextContent("ACA 400% FPL subsidy cliff (ACA MAGI): cliffs.aca");
});

test("the dataset note links the web address and drops the repository path", () => {
  // Built from parts: the frontend source may not hold an external origin as a literal.
  const url = ["https:", "", "data.example.org", "database/"].join("/");
  const text = `JST release 6 (${url}): USA returns. Licence CC BY-NC-SA 4.0 (data/historical/SOURCE.md).`;
  expect(withoutRepoPaths(text)).not.toContain("SOURCE.md");
  render(
    <p data-testid="note">
      <SourceText text={text} />
    </p>,
  );
  const note = screen.getByTestId("note");
  expect(within(note).getByRole("link", { name: "data.example.org" })).toHaveAttribute("href", url);
  expect(note).toHaveTextContent("Licence CC BY-NC-SA 4.0.");
  expect(note).not.toHaveTextContent("data/historical");
});

test("engine arrows show as real arrows", () => {
  expect(arrows("estate -> debts -> heirs")).toBe("estate → debts → heirs");
});

const HEIR = {
  heir_id: "h1",
  name: "Jordan",
  relationship: "child",
  received: "500000",
  debts: "100000",
  estate_tax: "0",
  inheritance_tax: "0",
  income_tax: "40000",
  net: "360000",
  accounts: [],
};

test("Heirs: plain line items, the policy as a muted line, each note once, the method folded", () => {
  const note = "Both people are treated as dying in the last plan year.";
  const result = {
    ...RESULT,
    inheritance: {
      events: [
        {
          year: 2065,
          decedents: ["taxpayer", "spouse"],
          survivor: null,
          location_name: null,
          gross_estate: "500000",
          to_spouse: "0",
          to_heirs: "500000",
          debts: "100000",
          estate_tax: "0",
          inheritance_tax: "0",
          inheritance_tax_to_spouse: "0",
          estate_taxes: {},
          blocked: [],
          notes: [note],
          heirs: [HEIR],
          local_lines: [],
          trace: [],
        },
      ],
      blocked: [],
      net_to_heirs: "360000",
      net_to_heirs_real: "360000",
      tax_on_heirs: "40000",
      gross_estate: "500000",
      policy: "tax_minimizing",
      method: "Estate -> debts -> estate tax -> heirs' income tax (IRC 691).",
      notes: [note],
    },
  } as unknown as ProjectionResult;
  render(<InheritancePanel result={result} real={false} />);
  const table = screen.getByRole("table", { name: "Inheritance waterfall" });
  for (const line of [
    "Estate at death",
    "− Mortgage still owed",
    "− Income tax heirs pay on inherited pre-tax accounts",
    "= Left to heirs",
  ])
    expect(within(table).getByRole("rowheader", { name: line })).toBeInTheDocument();
  const tiles = screen.getByLabelText("Inheritance summary");
  expect(tiles).toHaveTextContent("Left to heirs, after all tax");
  expect(tiles).toHaveTextContent("Total tax on the way to heirs");
  expect(tiles).not.toHaveTextContent("policy");
  expect(screen.getByTestId("heir-policy")).toHaveTextContent("tax minimizing schedule");
  expect(screen.getAllByText(note)).toHaveLength(1);
  const how = screen.getByText("How this is worked out").closest("details")!;
  expect(how).not.toHaveAttribute("open");
  expect(how).toHaveTextContent("Estate → debts → estate tax");
  expect(document.body).not.toHaveTextContent("->");
});

test("the help keeps the technical names behind the plain labels", () => {
  const text = JSON.stringify(HELP);
  expect(text).toContain("IRMAA");
  expect(text).toContain("10th-percentile");
});
