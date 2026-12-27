import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import EmptyState from "./EmptyState";

test("explains the app and offers both creation paths", () => {
  const onGuided = vi.fn();
  const onSample = vi.fn();
  render(<EmptyState onGuided={onGuided} onSample={onSample} onImport={vi.fn()} />);
  expect(
    screen.getByRole("heading", { name: /build your first retirement plan/i }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /create your first plan \(guided\)/i }));
  expect(onGuided).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: /explore with a sample household/i }));
  expect(onSample).toHaveBeenCalledOnce();
});

test("guided is primary; sample is secondary", () => {
  render(<EmptyState onGuided={vi.fn()} onSample={vi.fn()} onImport={vi.fn()} />);
  const guided = screen.getByRole("button", { name: /create your first plan/i });
  expect(guided).not.toHaveClass("secondary");
  expect(screen.getByRole("button", { name: /explore with a sample household/i })).toHaveClass(
    "secondary",
  );
});

test("lists what you'll need with a why for each item", () => {
  render(<EmptyState onGuided={vi.fn()} onSample={vi.fn()} onImport={vi.fn()} />);
  const details = screen.getByText(/what you'll need/i).closest("details");
  expect(details).not.toBeNull();
  for (const item of [
    "Birth dates",
    "Retirement dates",
    "balances",
    "Social Security",
    "spending",
    "Where you live",
  ]) {
    expect(details!.textContent).toMatch(new RegExp(item, "i"));
  }
});

test("carries the privacy reassurance and an import path", () => {
  const onImport = vi.fn();
  render(<EmptyState onGuided={vi.fn()} onSample={vi.fn()} onImport={onImport} />);
  expect(
    screen.getByText(/no bank links, no accounts, no data sent anywhere/i),
  ).toBeInTheDocument();
  const button = screen.getByRole("button", { name: /import a plan file/i });
  expect(button).toHaveClass("secondary"); // a real button, not the old inline link
  fireEvent.click(button);
  expect(onImport).toHaveBeenCalledOnce();
});
