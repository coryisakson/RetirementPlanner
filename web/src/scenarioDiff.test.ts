import { expect, test } from "vitest";
import { diffScenarios, showValue } from "./scenarioDiff";
import { SAMPLE } from "./testFixtures";

test("identical scenarios, whatever the key order, have no changes", () => {
  const reordered = JSON.parse(JSON.stringify(SAMPLE)) as typeof SAMPLE;
  reordered.spending = { one_off: [], indexed: true, annual: "105000.00" };
  expect(diffScenarios(SAMPLE, reordered)).toEqual([]);
});

test("changed, added and removed fields come out as dotted paths with array indexes", () => {
  const edited = structuredClone(SAMPLE);
  edited.spending.annual = "91000.00";
  edited.accounts[1].account.balance = "45000.00";
  edited.accounts.pop();
  edited.never_claim_social_security = true;
  const changes = diffScenarios(SAMPLE, edited);
  expect(changes).toContainEqual({
    path: "spending.annual",
    kind: "changed",
    a: "105000.00",
    b: "91000.00",
  });
  expect(changes).toContainEqual({
    path: "accounts[1]",
    kind: "removed",
    a: SAMPLE.accounts[1],
    b: undefined,
  });
  expect(changes).toContainEqual({
    path: "never_claim_social_security",
    kind: "added",
    a: undefined,
    b: true,
  });
});

test("values are shown short and readable", () => {
  expect(showValue("105000.00")).toBe("105000.00");
  expect(showValue(true)).toBe("yes");
  expect(showValue(undefined)).toBe("(none)");
  expect(showValue(null)).toBe("(none)");
  expect(showValue({ a: 1 })).toBe('{"a":1}');
});
