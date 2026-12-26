import { render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { syncScrollRegion } from "./scrollRegions";

function Table() {
  return (
    <div className="table-wrap">
      <table aria-label="Year by year">
        <tbody>
          <tr>
            <td>1</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// jsdom has no layout, so the measured widths are set by hand.
function size(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
}

afterEach(() => document.body.replaceChildren());

test("an overflowing table wrapper is a focusable, named region", () => {
  const { container } = render(<Table />);
  const wrap = container.querySelector<HTMLElement>(".table-wrap")!;
  size(wrap, 900, 300);
  syncScrollRegion(wrap);
  expect(screen.getByRole("region", { name: "Year by year" })).toBe(wrap);
  expect(wrap.tabIndex).toBe(0);
});

test("a table that fits adds no tab stop, and loses it again when it stops overflowing", () => {
  const { container } = render(<Table />);
  const wrap = container.querySelector<HTMLElement>(".table-wrap")!;
  size(wrap, 900, 300);
  syncScrollRegion(wrap);
  size(wrap, 300, 300);
  syncScrollRegion(wrap);
  expect(wrap.hasAttribute("tabindex")).toBe(false);
  expect(wrap.hasAttribute("role")).toBe(false);
  expect(wrap.hasAttribute("aria-label")).toBe(false);
});

test("a caption names the region when the table has no aria-label", () => {
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  wrap.innerHTML = "<table><caption>Tax by year</caption></table>";
  size(wrap, 900, 300);
  syncScrollRegion(wrap);
  expect(wrap.getAttribute("aria-label")).toBe("Tax by year");
});

test("a table with no label or caption gets a generic name", () => {
  const wrap = document.createElement("div");
  wrap.innerHTML = "<table></table>";
  size(wrap, 900, 300);
  syncScrollRegion(wrap);
  expect(wrap.getAttribute("aria-label")).toBe("Scrollable table");
});
