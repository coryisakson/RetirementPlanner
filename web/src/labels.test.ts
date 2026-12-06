import { expect, test } from "vitest";
import { humanize, PURPOSE_LABELS, purposeLabel, TREATMENT_LABELS, treatmentLabel } from "./labels";

// Mirrors engine TaxTreatment and Purpose (accounts/withdrawals.py).
const TREATMENTS = [
  "ordinary",
  "qualified_roth",
  "nonqualified_roth",
  "basis",
  "capital_gain",
  "hsa_medical",
];
const PURPOSES = ["rmd", "qcd", "sepp", "medical", "strategy", "spending", "conversion"];

test("every engine treatment and purpose has a plain-English label", () => {
  for (const t of TREATMENTS) expect(TREATMENT_LABELS[t]).toBeTruthy();
  for (const p of PURPOSES) expect(PURPOSE_LABELS[p]).toBeTruthy();
  expect(treatmentLabel("qualified_roth")).toBe("Qualified Roth (tax-free)");
  expect(purposeLabel("conversion")).toBe("Conversion (Roth)");
});

test("unknown and odd values humanize without crashing", () => {
  expect(treatmentLabel("some_new_rule")).toBe("some new rule");
  expect(purposeLabel("future_purpose")).toBe("future purpose");
  expect(purposeLabel("")).toBe("");
  expect(treatmentLabel("__")).toBe("  ");
  expect(humanize("a_b_c")).toBe("a b c");
  expect(purposeLabel("constructor")).toBe("constructor");
});
