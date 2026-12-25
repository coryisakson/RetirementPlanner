import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import StartHere from "./StartHere";

beforeEach(() => localStorage.clear());

test("shows three next steps for a plan without saved versions", () => {
  render(<StartHere planId={1} hasVersions={false} onRun={vi.fn()} onOpenTab={vi.fn()} />);
  expect(screen.getByRole("heading", { name: /start here/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /run your first projection/i })).toBeInTheDocument();
  expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(3);
});

test("calls onRun from the first step and onOpenTab from the second", () => {
  const onRun = vi.fn();
  const onOpenTab = vi.fn();
  render(<StartHere planId={1} hasVersions={false} onRun={onRun} onOpenTab={onOpenTab} />);
  fireEvent.click(screen.getByRole("button", { name: /run your first projection/i }));
  expect(onRun).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: /read the headline numbers/i }));
  expect(onOpenTab).toHaveBeenCalledWith("overview");
});

test("disables the run button while a run is in flight", () => {
  render(<StartHere planId={1} hasVersions={false} onRun={vi.fn()} onOpenTab={vi.fn()} running />);
  expect(screen.getByRole("button", { name: /run your first projection/i })).toBeDisabled();
});

test("stays hidden once the plan has a saved version or is dismissed", () => {
  const { unmount } = render(
    <StartHere planId={7} hasVersions onRun={vi.fn()} onOpenTab={vi.fn()} />,
  );
  expect(screen.queryByRole("heading", { name: /start here/i })).toBeNull();
  unmount();
  localStorage.setItem("rp.startHere.dismissed.8", "1");
  render(<StartHere planId={8} hasVersions={false} onRun={vi.fn()} onOpenTab={vi.fn()} />);
  expect(screen.queryByRole("heading", { name: /start here/i })).toBeNull();
});

test("dismiss writes localStorage and removes the card", () => {
  render(<StartHere planId={9} hasVersions={false} onRun={vi.fn()} onOpenTab={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
  expect(localStorage.getItem("rp.startHere.dismissed.9")).toBe("1");
  expect(screen.queryByRole("heading", { name: /start here/i })).toBeNull();
});
