import { expect, test } from "vitest";
import { parseServerErrors, pathLabel, plainMessage, projectionWarnings } from "./issues";
import { RESULT } from "./testFixtures";

test("the 422 text splits into one error per field", () => {
  expect(
    parseServerErrors(
      "taxpayer.birth_date: Input should be a valid date; spending.annual: Field required",
    ),
  ).toEqual([
    { path: "taxpayer.birth_date", message: "Input should be a valid date" },
    { path: "spending.annual", message: "Field required" },
  ]);
  // A message that itself contains a colon keeps it.
  expect(parseServerErrors("name: Value error: too long")).toEqual([
    { path: "name", message: "Value error: too long" },
  ]);
});

test("paths and messages read as plain words", () => {
  expect(pathLabel("accounts.0.balance")).toBe("Accounts, item 1, Balance");
  expect(pathLabel("assumptions.returns.real_estate")).toBe("Assumptions, Returns, Real estate");
  expect(plainMessage("Field required")).toBe("This field is required.");
  expect(plainMessage("Input should be greater than or equal to 0")).toBe("Must be at least 0.");
  expect(plainMessage("something odd")).toBe("Something odd.");
});

test("projection warnings carry a severity and a place to look", () => {
  const list = projectionWarnings(RESULT);
  const shortfall = list.find((w) => w.key === "shortfall");
  expect(shortfall?.severity).toBe("High");
  expect(shortfall?.open).toEqual({ kind: "output", id: "projection" });
  expect(list.find((w) => w.key === "near-cliff")?.severity).toBe("Medium");
  expect(projectionWarnings(null)).toEqual([]);
});
