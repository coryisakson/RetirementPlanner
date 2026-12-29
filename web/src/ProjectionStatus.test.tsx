import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import ProjectionStatus from "./ProjectionStatus";

const base = { hasResult: false, pending: false, error: null, onRun: () => {} };

test("pending: a labelled status with a spinner, and no run prompt", () => {
  render(<ProjectionStatus {...base} pending what="the year table" />);
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Calculating the projection...");
  expect(status.querySelector(".spinner")).not.toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByText(/Run the projection/)).toBeNull();
});

test("error: shows the message and a Re-run button that runs again", () => {
  const onRun = vi.fn();
  render(
    <ProjectionStatus
      {...base}
      error={new Error("rmd rule blocked")}
      onRun={onRun}
      what="cliffs"
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(/rmd rule blocked/i);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  expect(onRun).toHaveBeenCalledTimes(1);
});

test("empty: nothing was requested, so it offers to run and says what it will show", () => {
  const onRun = vi.fn();
  render(<ProjectionStatus {...base} onRun={onRun} what="the heirs' net" />);
  expect(screen.getByText(/to see the heirs' net/)).toBeInTheDocument();
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Run projection" }));
  expect(onRun).toHaveBeenCalledTimes(1);
});

test("done: renders nothing, also while a rerun is pending", () => {
  const { container, rerender } = render(<ProjectionStatus {...base} hasResult what="x" />);
  expect(container).toBeEmptyDOMElement();
  rerender(<ProjectionStatus {...base} hasResult pending what="x" />);
  expect(container).toBeEmptyDOMElement();
});
