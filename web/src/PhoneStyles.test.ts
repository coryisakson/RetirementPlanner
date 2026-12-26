import { expect, test } from "vitest";
import css from "./styles.css?raw";

// jsdom has no layout, so these pin the phone rules in the stylesheet. The rules must sit in a
// max-width: 640px block that comes after the base rules they override.
const PHONE = "@media (max-width: 640px) {";

/** The declarations of the first rule in a phone block whose selector list contains `selector`. */
function phoneRule(selector: string): string {
  let from = 0;
  for (;;) {
    const at = css.indexOf(PHONE, from);
    if (at < 0) return "";
    const end = css.indexOf("\n}\n", at);
    const block = css.slice(at, end);
    const re = /([^{}]+)\{([^{}]*)\}/g;
    for (let m = re.exec(block); m; m = re.exec(block)) {
      const sels = m[1]!.split(",").map((s) => s.trim());
      if (sels.includes(selector)) return m[2]!;
    }
    from = at + PHONE.length;
  }
}

const rem = (decl: string, prop: string) =>
  Number(new RegExp(`${prop}: ([\\d.]+)rem`).exec(decl)?.[1]);

test.each([
  ".kpi-details",
  ".wizard-steps button.link",
  ".collapsible-head button.link",
  "td > button.link",
  "nav a",
  "nav button.link",
  ".explainer summary",
  ".ov-why p > a",
  ".explainer p > a",
  ".helptip-pop a",
])("phone tap target %s is at least 32px tall", (selector) => {
  const decl = phoneRule(selector);
  expect(decl, selector).not.toBe("");
  expect(rem(decl, "min-height")).toBeGreaterThanOrEqual(2);
});

test("radios get a larger label hit area on phones", () => {
  const decl = phoneRule('label:has(> input[type="radio"])');
  expect(rem(decl, "min-height")).toBeGreaterThanOrEqual(2);
  expect(decl).toMatch(/padding:/);
});

test("phone rules come after the base rules they override", () => {
  const phone = css.indexOf(".wizard-steps button.link");
  expect(phone).toBeGreaterThan(css.indexOf("\nbutton.link {"));
  expect(phone).toBeGreaterThan(css.indexOf(".kpi-details {"));
  expect(phone).toBeGreaterThan(css.indexOf(".wizard-steps li.visited button {"));
});

test("inputs, selects and textareas are 16px on phones so iOS does not zoom", () => {
  const decl = phoneRule('input:not([type="checkbox"]):not([type="radio"]):not([type="range"])');
  expect(decl).toMatch(/font-size: 16px/);
  expect(phoneRule(".field select")).toMatch(/font-size: 16px/);
  expect(phoneRule("textarea")).toMatch(/font-size: 16px/);
});

/** The declarations of the first base (outside @media) rule whose selector list is `selector`. */
function baseRule(selector: string): string {
  const re = /(^|\n)([^{}@\n][^{}]*)\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (m[2]!.trim() === selector) return m[3]!;
  }
  return "";
}

test("help-tip button is a 24px circle and keeps its min-height reset", () => {
  const decl = baseRule(".helptip-btn");
  expect(rem(decl, "width")).toBeGreaterThanOrEqual(1.5);
  expect(rem(decl, "height")).toBeGreaterThanOrEqual(1.5);
  expect(decl).toMatch(/min-height: 0;/);
  expect(decl).toMatch(/border-radius: 50%/);
});
