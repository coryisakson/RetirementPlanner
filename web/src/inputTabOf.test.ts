import { expect, test } from "vitest";
import { inputTabOf } from "./ScenarioForm";

// Which input tab "Go to field" opens for a server error's path. Pensions are entered on Income.
test("pension errors open Income, not the household tab", () => {
  expect(inputTabOf("taxpayer.pension.start_year")).toBe("income");
  expect(inputTabOf("spouse.pension.annual")).toBe("income");
  expect(inputTabOf("estate.pension_survivor_share")).toBe("income");
});

test("other person and estate paths keep their tabs", () => {
  expect(inputTabOf("taxpayer.birth_date")).toBe("household");
  expect(inputTabOf("taxpayer.wages")).toBe("income");
  expect(inputTabOf("estate.heirs.0.birth_date")).toBe("estate");
});
