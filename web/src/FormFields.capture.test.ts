import { expect, test } from "vitest";
import src from "./FormFields.tsx?raw";

// A state update in the capture phase re-renders a controlled box before its own onChange runs,
// which wipes the typed key in a real browser. jsdom's change events do not reproduce it.
test("Field does not validate during the input capture phase", () => {
  expect(src).not.toContain("onInputCapture");
});
