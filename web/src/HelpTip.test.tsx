import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import Explainer from "./Explainer";
import { EXPLAINERS, HELP } from "./help";
import HelpTip from "./HelpTip";

beforeEach(() => {
  HELP["test.field"] = {
    short: "A short note, in dollars.",
    long: "More detail.",
    sourceKey: "rmd",
  };
  HELP["test.plain"] = { short: "No source here." };
  EXPLAINERS["test.section"] = {
    body: ["One.", "Two.", "Three."],
    sourceKey: "rmd",
    simplifications: ["Limit A.", "Limit B."],
  };
});
afterEach(() => {
  delete HELP["test.field"];
  delete HELP["test.plain"];
  delete EXPLAINERS["test.section"];
});

test("the popover opens on focus and click, and shows short, long and the source link", () => {
  render(<HelpTip id="test.field" label="Annual spending" />);
  const btn = screen.getByRole("button", { name: "Help: Annual spending" });
  expect(btn).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("A short note, in dollars.")).not.toBeInTheDocument();
  fireEvent.focus(btn);
  expect(btn).toHaveAttribute("aria-expanded", "true");
  const note = screen.getByText("A short note, in dollars.").closest("[role=note]");
  expect(btn.getAttribute("aria-describedby")).toBe(note?.id);
  expect(screen.getByText("More detail.")).toBeInTheDocument();
  const link = screen.getByRole("link", { name: "Source" });
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link.getAttribute("href")).toMatch(/^https:\/\//);
});

test("hover opens it, leaving closes it", () => {
  render(<HelpTip id="test.plain" label="Plain" />);
  const btn = screen.getByRole("button", { name: "Help: Plain" });
  fireEvent.mouseEnter(btn.parentElement as HTMLElement);
  expect(screen.getByText("No source here.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Source" })).not.toBeInTheDocument();
  fireEvent.mouseLeave(btn.parentElement as HTMLElement);
  expect(screen.queryByText("No source here.")).not.toBeInTheDocument();
});

test("Esc closes it and does not reach an outer Esc handler", () => {
  let outer = 0;
  document.addEventListener("keydown", () => (outer += 1), { once: true });
  render(<HelpTip id="test.plain" label="Plain" />);
  const btn = screen.getByRole("button", { name: "Help: Plain" });
  fireEvent.focus(btn);
  fireEvent.keyDown(btn, { key: "Escape" });
  expect(screen.queryByText("No source here.")).not.toBeInTheDocument();
  expect(outer).toBe(0);
});

test("blur closes it, except when focus moves to the source link", () => {
  render(<HelpTip id="test.field" label="Spending" />);
  const btn = screen.getByRole("button", { name: "Help: Spending" });
  fireEvent.focus(btn);
  fireEvent.blur(btn, { relatedTarget: screen.getByRole("link", { name: "Source" }) });
  expect(screen.getByText("A short note, in dollars.")).toBeInTheDocument();
  fireEvent.blur(btn, { relatedTarget: null });
  expect(screen.queryByText("A short note, in dollars.")).not.toBeInTheDocument();
});

test("an unknown id renders nothing", () => {
  const { container } = render(<HelpTip id="nope" label="x" />);
  expect(container).toBeEmptyDOMElement();
});

test("the explainer is a collapsed details with a source and a simplifications list", () => {
  render(<Explainer id="test.section" />);
  const summary = screen.getByText("How this works");
  const details = summary.closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  expect(screen.getByText("One. Two. Three.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Source" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  expect(screen.getByRole("heading", { name: "Simplifications" })).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});
