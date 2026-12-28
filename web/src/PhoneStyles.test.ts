import { expect, test } from "vitest";
import css from "./styles.css?raw";

// jsdom has no layout, so these pin the phone rules in the stylesheet. The rules must sit in a
// max-width: 640px block that comes after the base rules they override.
const PHONE = "@media (max-width: 640px) {";

/** The declarations of every rule in a phone block whose selector list contains `selector`,
 * joined in file order. */
function phoneRule(selector: string): string {
  const found: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf(PHONE, from);
    if (at < 0) return found.join("\n");
    const end = css.indexOf("\n}\n", at);
    const block = css.slice(at, end).replace(/\/\*[\s\S]*?\*\//g, "");
    const re = /([^{}]+)\{([^{}]*)\}/g;
    for (let m = re.exec(block); m; m = re.exec(block)) {
      const sels = m[1]!.split(",").map((x) => x.trim());
      if (sels.includes(selector)) found.push(m[2]!);
    }
    from = at + PHONE.length;
  }
}

const rem = (decl: string, prop: string) =>
  Number(new RegExp(`${prop}: ([\\d.]+)rem`).exec(decl)?.[1]);

test.each([
  ".kpi-details",
  ".wizard-steps button.link",
  ".go-to-step",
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
  const re = /(^|\n)([^{}@\s][^{}]*)\{([^{}]*)\}/g;
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let m = re.exec(bare); m; m = re.exec(bare)) {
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

test("phone: only the header is pinned, the toolbar scrolls away", () => {
  expect(baseRule(".toolbar")).toMatch(/position: sticky/);
  expect(phoneRule(".toolbar")).toMatch(/position: static/);
});

test("phone: the in-plan wordmark is visually hidden (still the page h1)", () => {
  const decl = phoneRule(".app-header.compact .app-wordmark");
  expect(decl).toMatch(/clip-path: inset\(50%\)/);
  expect(decl).not.toMatch(/display: none/);
  expect(phoneRule(".app-header:not(.compact) .app-wordmark")).toMatch(/font-size: 1.05rem/);
});

test("phone: selects, inputs and the profile JSON box fit the column", () => {
  for (const sel of [".inline select", ".comparison select", "textarea"]) {
    expect(phoneRule(sel), sel).toMatch(/max-width: 100%/);
  }
});

test("phone: wide tables get an edge-shadow scroll cue and a wrapping first column", () => {
  expect(phoneRule(".table-wrap")).toMatch(/linear-gradient/);
  expect(phoneRule(".table-wrap td:first-child")).toMatch(/white-space: normal/);
});

test("phone home: resume buttons sit in a wrapping row at natural width", () => {
  const all = phoneRule(".resume-actions");
  expect(all).toMatch(/flex-direction: row/);
  expect(all).toMatch(/flex-wrap: wrap/);
  expect(all).toMatch(/align-items: center/);
  expect(phoneRule(".resume-actions button")).not.toMatch(/width: 100%/);
  const btn = phoneRule(".resume-actions > button");
  expect(btn).toMatch(/flex: 0 0 auto/);
  expect(rem(btn, "min-height")).toBeGreaterThanOrEqual(2.75);
  // The card column must not stretch the actions to its width.
  expect(phoneRule(".home .resume-card")).not.toMatch(/align-items: stretch/);
});

test("phone home: the open copy form puts the name on its own row, buttons at natural width", () => {
  expect(phoneRule(".home .copy-form input")).toMatch(/flex: 1 1 100%/);
  const btn = phoneRule(".home .copy-form button");
  expect(btn).toMatch(/flex: 0 0 auto/);
  expect(rem(btn, "min-height")).toBeGreaterThanOrEqual(2.75);
});

test("phone home: Duplicate is not stretched to fill the plan row", () => {
  expect(phoneRule(".home .plans-table td.row-actions > button")).not.toMatch(/flex: 1/);
  const row = phoneRule(".home .plans-table td.row-actions");
  expect(row).toMatch(/justify-content: flex-start/);
  expect(row).toMatch(/gap: 0.5rem/);
});

test("phone home: plan links, checkboxes and footer toggles are big enough to tap", () => {
  const link = phoneRule(".home .plan-link");
  expect(link).toMatch(/display: inline-block/);
  expect(rem(link, "min-height")).toBeGreaterThanOrEqual(2.75);
  const box = phoneRule('.home input[type="checkbox"]');
  expect(rem(box, "width")).toBeGreaterThanOrEqual(1.25);
  expect(rem(box, "height")).toBeGreaterThanOrEqual(1.25);
  expect(phoneRule('footer input[type="checkbox"]')).toBe(box);
  expect(rem(phoneRule(".update-toggle label"), "min-height")).toBeGreaterThanOrEqual(2.75);
});

test("phone footer stacks the disclaimer, status lines and toggles", () => {
  expect(phoneRule("footer")).toMatch(/flex-direction: column/);
  expect(phoneRule(".health-line")).toMatch(/margin-left: 0/);
  expect(phoneRule(".update-toggle")).toMatch(/margin-left: 0/);
});

test("the shared phone fold is hidden on wider screens and shown on phones", () => {
  expect(baseRule(".phone-fold > summary")).toMatch(/display: none/);
  expect(phoneRule(".phone-fold > summary")).toMatch(/min-height: 2rem/);
});
