import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";
import { Field, MoneyInput, PercentInput } from "./FormFields";
import NumberInput, { BlockedNote, StaleResultsNote } from "./NumberInput";

// Synthetic values only.

const SOURCES = import.meta.glob("./*.tsx", { query: "?raw", import: "default", eager: true });

test("no raw type=number input is left outside NumberInput", () => {
  const offenders = Object.entries(SOURCES)
    .filter(([path]) => !path.endsWith(".test.tsx") && !path.endsWith("/NumberInput.tsx"))
    .filter(([, source]) => /type=["'{]\s*["']?number/.test(source as string))
    .map(([path]) => path);
  expect(offenders).toEqual([]);
});

/** A required "Retirement age" box (50 to 80) that records every value the model receives. */
function Boxed({
  start = 62,
  nullable = false,
  ...props
}: {
  start?: number | null;
  nullable?: boolean;
  min?: number;
  max?: number;
  clamp?: boolean;
  strict?: boolean;
  step?: number | "any";
}) {
  const [value, setValue] = useState<number | null>(start);
  const [log, setLog] = useState<(number | null)[]>([]);
  const onValue = (n: number | null) => {
    setValue(n);
    setLog((l) => [...l, n]);
  };
  return (
    <>
      <label className="field">
        <span>Retirement age (years)</span>
        {nullable ? (
          <NumberInput nullable value={value} onValue={onValue} {...props} />
        ) : (
          <NumberInput value={value} onValue={(n) => onValue(n)} min={50} max={80} {...props} />
        )}
      </label>
      <button type="button" onClick={() => setValue(70)}>
        Load 70
      </button>
      <output data-testid="model">{value === null ? "null" : String(value)}</output>
      <output data-testid="log">{JSON.stringify(log)}</output>
      <BlockedNote what="Saving" />
      <StaleResultsNote />
    </>
  );
}

const box = () => screen.getByLabelText(/Retirement age/) as HTMLInputElement;
const model = () => screen.getByTestId("model").textContent;
const log = () => JSON.parse(screen.getByTestId("log").textContent ?? "[]") as unknown[];
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const leave = () => fireEvent.blur(box());

test("clearing the box leaves it empty: no 0 is written and typing 65 shows 65", () => {
  render(<Boxed />);
  type("");
  expect(box()).toHaveDisplayValue("");
  expect(model()).toBe("62");
  expect(log()).toEqual([]);
  type("6");
  type("65");
  expect(box()).toHaveDisplayValue("65");
  expect(model()).toBe("65");
  leave();
  expect(box()).toHaveDisplayValue("65");
});

test("typing 65 in a box with a minimum of 50 does not stop at 6", () => {
  render(<Boxed />);
  type("6");
  expect(log()).toEqual([]); // on the way to 65: nothing is sent, nothing is replaced
  expect(box()).toHaveDisplayValue("6");
  type("65");
  expect(log()).toEqual([65]);
});

test("a required box left blank is an error: it stays empty and is not restored", () => {
  render(<Boxed />);
  type("");
  expect(box()).not.toHaveAttribute("aria-invalid"); // not reported while typing
  leave();
  expect(box()).toHaveDisplayValue("");
  expect(box()).toHaveAttribute("aria-invalid", "true");
  const message = screen.getByText("Retirement age is required", { selector: ".field-error" });
  expect(message.className).toContain("field-error");
  expect(box().getAttribute("aria-describedby")).toBe(message.id);
  expect(model()).toBe("62");
  expect(log()).toEqual([]);
});

test("a blank required box blocks saving, names the field, and fixing it clears the block", () => {
  render(<Boxed />);
  type("");
  leave();
  expect(screen.getByText(/Saving is blocked/)).toHaveTextContent("Retirement age is required");
  expect(screen.getByText(/do not reflect Retirement age/)).toBeInTheDocument();
  type("66");
  expect(screen.queryByText(/Saving is blocked/)).toBeNull();
  expect(screen.queryByText(/do not reflect/)).toBeNull();
  expect(box()).not.toHaveAttribute("aria-invalid");
});

test("the blank box is invalid to the form (for the issues list) and opens a collapsed fold", () => {
  render(
    <details>
      <summary>More</summary>
      <Boxed />
    </details>,
  );
  const fold = document.querySelector("details") as HTMLDetailsElement;
  expect(fold.open).toBe(false);
  expect(box().validity.valid).toBe(true);
  type("");
  expect(box().validity.valid).toBe(false);
  expect(box().validationMessage).toBe("Retirement age is required");
  expect(fold.open).toBe(true);
});

test("a nullable box commits null when emptied and is not an error", () => {
  render(<Boxed nullable start={1990} />);
  type("");
  expect(log()).toEqual([null]);
  leave();
  expect(box()).toHaveDisplayValue("");
  expect(box()).not.toHaveAttribute("aria-invalid");
  expect(screen.queryByText(/Saving is blocked/)).toBeNull();
});

test("an out-of-range number is an inline error on blur and is not replaced", () => {
  render(<Boxed />);
  type("95");
  leave();
  expect(box()).toHaveDisplayValue("95");
  expect(box()).toHaveAttribute("aria-invalid", "true");
  // Both limits are said in one message (input-screens.md §15).
  expect(screen.getAllByText("Enter a number between 50 and 80.").length).toBeGreaterThan(0);
  expect(screen.getByText(/Saving is blocked/)).toHaveTextContent("between 50 and 80");
  type("45");
  leave();
  expect(box()).toHaveDisplayValue("45");
  expect(screen.getAllByText("Enter a number between 50 and 80.").length).toBeGreaterThan(0);
});

test("strict never sends an out-of-range number to the model", () => {
  render(<Boxed strict />);
  type("95");
  leave();
  expect(log()).toEqual([]);
  expect(box()).toHaveDisplayValue("95");
  expect(box()).toHaveAttribute("aria-invalid", "true");
});

test("clamp moves an out-of-range number to the limit on blur, not while typing", () => {
  render(<Boxed clamp />);
  type("95");
  expect(box()).toHaveDisplayValue("95");
  leave();
  expect(box()).toHaveDisplayValue("80");
  expect(model()).toBe("80");
  expect(box()).not.toHaveAttribute("aria-invalid");
});

test("blur drops leading zeros but a typed 0 stays 0", () => {
  render(<Boxed min={0} max={100} />);
  type("007");
  expect(box()).toHaveDisplayValue("007"); // as typed while focused
  expect(model()).toBe("7");
  leave();
  expect(box()).toHaveDisplayValue("7");
  type("0");
  leave();
  expect(box()).toHaveDisplayValue("0");
  expect(model()).toBe("0");
  type("00");
  leave();
  expect(box()).toHaveDisplayValue("0");
});

test("a change from outside (undo, load, preset) updates the box and clears an error", () => {
  render(<Boxed />);
  type("");
  leave();
  expect(box()).toHaveAttribute("aria-invalid", "true");
  fireEvent.click(screen.getByRole("button", { name: "Load 70" }));
  expect(box()).toHaveDisplayValue("70");
  expect(box()).not.toHaveAttribute("aria-invalid");
  expect(screen.queryByText(/Saving is blocked/)).toBeNull();
});

test("the box keeps the typed text when the model echoes the same number", () => {
  render(<Boxed min={0} max={100} step="any" />);
  type("5.50");
  expect(box()).toHaveDisplayValue("5.50");
  expect(model()).toBe("5.5");
});

test("min, max and step stay on the input", () => {
  render(<Boxed min={50} max={80} step={5} />);
  expect(box()).toHaveAttribute("min", "50");
  expect(box()).toHaveAttribute("max", "80");
  expect(box()).toHaveAttribute("step", "5");
  expect(box()).toHaveAttribute("type", "number");
});

test("a disabled box is never an error", () => {
  render(<NumberInput value={null} onValue={() => {}} disabled aria-label="Off" />);
  expect(screen.getByLabelText("Off")).toHaveAttribute("type", "number");
  expect(screen.getByLabelText("Off")).toBeDisabled();
  expect(screen.getByLabelText<HTMLInputElement>("Off").validity.valid).toBe(true);
});

test("inside a Field the error shows in the field, which is outlined", () => {
  render(
    <Field label="Years">
      <NumberInput value={5} onValue={() => {}} min={1} max={9} />
    </Field>,
  );
  const input = screen.getByLabelText(/Years/) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.blur(input);
  expect(screen.getByText("Years is required")).toHaveAttribute(
    "id",
    input.getAttribute("aria-describedby"),
  );
  expect(input.closest("label")).toHaveClass("has-problem");
});

test("money and percent boxes: blank is an error, decimal text is passed on as typed", () => {
  const got: string[] = [];
  render(
    <>
      <MoneyInput label="Wages" value="1000" onChange={(v) => got.push(`money ${v}`)} />
      <PercentInput label="Return" value="0.06" onChange={(v) => got.push(`pct ${v}`)} />
    </>,
  );
  const wages = screen.getByLabelText("Wages") as HTMLInputElement;
  fireEvent.change(wages, { target: { value: "" } });
  fireEvent.blur(wages);
  expect(wages).toHaveDisplayValue("");
  expect(screen.getByText("Wages is required")).toBeInTheDocument();
  fireEvent.change(wages, { target: { value: "2500.50" } });
  const ret = screen.getByLabelText("Return (%)");
  fireEvent.change(ret, { target: { value: "7.25" } });
  expect(got).toEqual(["money 2500.50", "pct 0.0725"]);
});

test("the number is gone from the shared list when the box unmounts", () => {
  const { unmount } = render(<Boxed />);
  type("");
  expect(screen.getByText(/Saving is blocked/)).toBeInTheDocument();
  unmount();
  render(<BlockedNote what="Saving" />);
  expect(screen.queryByText(/Saving is blocked/)).toBeNull();
  act(() => {});
});
