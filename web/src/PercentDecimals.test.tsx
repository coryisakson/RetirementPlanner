import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { PercentInput } from "./FormFields";

test("a percent field accepts two decimals such as 5.75", () => {
  let got = "";
  render(<PercentInput label="Stocks return" value="0.06" onChange={(v) => (got = v)} />);
  const input = screen.getByLabelText("Stocks return (%)") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "5.75" } });
  expect(got).toBe("0.0575");
  expect(input.validity.stepMismatch).toBe(false);
  expect(screen.queryByRole("status")).toBeNull();
});

test("a rejected value names the field's problem next to the field", () => {
  render(<PercentInput label="Stocks return" value="0.06" onChange={() => {}} />);
  const input = screen.getByLabelText("Stocks return (%)") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "250" } });
  fireEvent.input(input, { target: { value: "250" } });
  const msg = screen.getByRole("status");
  expect(msg).toBeInTheDocument();
  expect(msg.textContent?.length).toBeGreaterThan(0);
  expect(input.closest("label")).toHaveClass("has-problem");
});
