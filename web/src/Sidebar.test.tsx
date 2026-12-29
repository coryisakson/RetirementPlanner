import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";
import { NAV_ICONS } from "./icons";
import { OUTPUT_TABS, REVIEW_TAB } from "./ProjectionPage";
import { INPUT_TABS } from "./ScenarioForm";
import Sidebar from "./Sidebar";
import { Badge, type TabDef } from "./Tabs";

// Synthetic navigation: two groups, as on the plan page.
const A: TabDef[] = [
  { id: "one", label: "First long name", short: "First" },
  {
    id: "two",
    label: "Second long name",
    short: "Second",
    badge: <Badge kind="danger">2 errors</Badge>,
  },
  { id: "three", label: "Third long name", short: "Third" },
];
const B: TabDef[] = [
  { id: "x", label: "Ex long name", short: "Ex" },
  { id: "y", label: "Why long name", short: "Why" },
];

function Harness() {
  const [group, setGroup] = useState("a");
  const [a, setA] = useState("one");
  const [b, setB] = useState("x");
  return (
    <Sidebar
      label="Navigation"
      activeGroup={group}
      groups={[
        {
          id: "a",
          label: "ALPHA",
          prefix: "pa",
          tabs: A,
          active: a,
          onSelect: (id) => {
            setGroup("a");
            setA(id);
          },
        },
        {
          id: "b",
          label: "BETA",
          prefix: "pb",
          tabs: B,
          active: b,
          onSelect: (id) => {
            setGroup("b");
            setB(id);
          },
        },
      ]}
    />
  );
}

const list = (name: string) => screen.getByRole("tablist", { name });

test("two vertical tablists, short labels shown, long labels as accessible names", () => {
  render(<Harness />);
  const a = list("ALPHA");
  expect(a).toHaveAttribute("aria-orientation", "vertical");
  const tabs = within(a).getAllByRole("tab");
  expect(tabs.map((t) => t.querySelector(".side-short")?.textContent)).toEqual([
    "First",
    "Second",
    "Third",
  ]);
  expect(within(a).getByRole("tab", { name: "First long name" })).toHaveAttribute(
    "aria-controls",
    "pa-panel-one",
  );
  expect(within(a).getByRole("tab", { name: "First long name" })).toHaveAttribute(
    "id",
    "pa-tab-one",
  );
  expect(within(list("BETA")).getAllByRole("tab")).toHaveLength(2);
});

test("only the active tab of the active group is selected; the other group keeps its own stop", () => {
  render(<Harness />);
  expect(screen.getByRole("tab", { name: "First long name" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tab", { name: "Second long name 2 errors" })).toHaveAttribute(
    "tabindex",
    "-1",
  );
  expect(screen.getByRole("tab", { name: "Ex long name" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  expect(screen.getByRole("tab", { name: "Ex long name" })).toHaveAttribute("tabindex", "0");
  fireEvent.click(screen.getByRole("tab", { name: "Why long name" }));
  expect(screen.getByRole("tab", { name: "Why long name" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tab", { name: "First long name" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
});

test("arrow keys, Home and End move selection and focus within a group, wrapping", () => {
  render(<Harness />);
  const tabs = within(list("ALPHA")).getAllByRole("tab");
  tabs[0].focus();
  fireEvent.keyDown(tabs[0], { key: "ArrowDown" });
  expect(tabs[1]).toHaveAttribute("aria-selected", "true");
  expect(tabs[1]).toHaveFocus();
  fireEvent.keyDown(tabs[1], { key: "End" });
  expect(tabs[2]).toHaveFocus();
  fireEvent.keyDown(tabs[2], { key: "ArrowDown" });
  expect(tabs[0]).toHaveFocus();
  fireEvent.keyDown(tabs[0], { key: "ArrowUp" });
  expect(tabs[2]).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(tabs[2], { key: "Home" });
  expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  // Keys of a horizontal tab strip do nothing in a vertical list.
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(tabs[0]).toHaveAttribute("aria-selected", "true");
});

test("badges stay on the item and in its accessible name", () => {
  render(<Harness />);
  const tab = screen.getByRole("tab", { name: "Second long name 2 errors" });
  expect(within(tab).getByText("2 errors")).toBeInTheDocument();
});

test("a group heading collapses its items and remembers it", () => {
  const first = render(<Harness />);
  const heading = screen.getByRole("button", { name: "ALPHA" });
  expect(heading).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(heading);
  expect(heading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("tab", { name: "First long name" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Ex long name" })).toBeInTheDocument();
  first.unmount();
  render(<Harness />);
  expect(screen.getByRole("button", { name: "ALPHA" })).toHaveAttribute("aria-expanded", "false");
});

test("the rail toggle shrinks the sidebar to icons and is remembered", () => {
  const first = render(<Harness />);
  const nav = screen.getByRole("navigation", { name: "Navigation" });
  expect(nav).not.toHaveClass("rail");
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  expect(nav).toHaveClass("rail");
  // Still usable: the items keep their accessible names.
  expect(screen.getByRole("tab", { name: "First long name" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Expand navigation" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  first.unmount();
  render(<Harness />);
  expect(screen.getByRole("navigation", { name: "Navigation" })).toHaveClass("rail");
});

test("rail mode shows a label flyout on hover and keyboard focus, keeping the accessible name", () => {
  render(<Harness />);
  expect(document.querySelector(".side-flyout")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  const tab = screen.getByRole("tab", { name: "First long name" });
  expect(tab).not.toHaveAttribute("title");
  fireEvent.mouseEnter(tab);
  const fly = document.querySelector(".side-flyout");
  expect(fly).toHaveTextContent("First long name");
  expect(fly).toHaveAttribute("aria-hidden", "true");
  // The flyout is a sibling of the items, not inside them, so the accessible name is unchanged.
  expect(screen.getByRole("tab", { name: "First long name" })).toBeInTheDocument();
  fireEvent.mouseLeave(tab);
  expect(document.querySelector(".side-flyout")).toBeNull();
  fireEvent.focus(screen.getByRole("tab", { name: "Ex long name" }));
  expect(document.querySelector(".side-flyout")).toHaveTextContent("Ex long name");
  fireEvent.keyDown(screen.getByRole("tab", { name: "Ex long name" }), { key: "Escape" });
  expect(document.querySelector(".side-flyout")).toBeNull();
});

test("expanded mode keeps the title and shows no flyout", () => {
  render(<Harness />);
  const tab = screen.getByRole("tab", { name: "First long name" });
  expect(tab).toHaveAttribute("title", "First long name");
  fireEvent.mouseEnter(tab);
  expect(document.querySelector(".side-flyout")).toBeNull();
});

test("every plan-page sidebar id has its own icon, hidden from assistive tech", () => {
  const defs = (tabs: readonly { id: string; label: string; short: string }[]): TabDef[] =>
    tabs.map(({ id, label, short }) => ({ id, label, short }));
  render(
    <Sidebar
      label="Navigation"
      activeGroup="inputs"
      groups={[
        {
          id: "inputs",
          label: "INPUTS",
          prefix: "in",
          tabs: defs([REVIEW_TAB, ...INPUT_TABS]),
          active: "household",
          onSelect: () => {},
        },
        {
          id: "results",
          label: "RESULTS",
          prefix: "out",
          tabs: defs(OUTPUT_TABS),
          active: "overview",
          onSelect: () => {},
        },
      ]}
    />,
  );
  const tabs = screen.getAllByRole("tab");
  expect(tabs).toHaveLength(1 + INPUT_TABS.length + OUTPUT_TABS.length);
  // The toolbar's History button uses the history icon too.
  expect(NAV_ICONS.history).toBe("history");
  for (const tab of tabs) {
    const icon = tab.querySelector("svg.side-icon");
    expect(icon, tab.id).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("focusable", "false");
    expect(icon!.getAttribute("data-icon"), tab.id).not.toBe("dot");
    expect(tab.querySelector(".side-mono")).toBeNull();
  }
  // Names are the long labels, unchanged.
  expect(screen.getByRole("tab", { name: "You and your household" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Market risk" })).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Ideas" })).toBeInTheDocument();
});

test("an id without an icon gets the generic dot", () => {
  render(<Harness />);
  const icon = screen.getByRole("tab", { name: "First long name" }).querySelector("svg.side-icon");
  expect(icon).toHaveAttribute("data-icon", "dot");
});

test("a fresh profile (empty localStorage) shows expanded, labelled navigation", () => {
  expect(window.localStorage.length).toBe(0);
  render(<Harness />);
  const nav = screen.getByRole("navigation", { name: "Navigation" });
  expect(nav).not.toHaveClass("rail");
  expect(screen.getByRole("button", { name: "Collapse navigation" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  // Group headings and each item's short label are visible text, not icons alone.
  expect(within(nav).getByText("ALPHA")).toBeInTheDocument();
  expect(within(nav).getByText("First")).toBeInTheDocument();
  expect(within(nav).getByText("Why")).toBeInTheDocument();
});
