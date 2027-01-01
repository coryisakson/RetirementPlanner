import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { fromPercent, toPercent } from "./format";
import HelpTip from "./HelpTip";
import { browserMessage } from "./issues";
import NumberInput from "./NumberInput";
import { FieldProblemContext } from "./numberErrors";

/** Puts a "?" beside a field, outside its label, so the label's text (and the field's accessible
 * name) stay as they are. Without a help id it renders the field alone. */
export function WithHelp({
  help,
  label,
  children,
}: {
  help?: string;
  /** The field's name, for the "?" button's accessible name. */
  label: string;
  children: ReactNode;
}) {
  if (!help) return <>{children}</>;
  return (
    <div className="has-help">
      {children}
      <HelpTip id={help} label={label} />
    </div>
  );
}

export function Field({
  label,
  help,
  inline,
  hint,
  hintId,
  children,
}: {
  label: string;
  /** Id of the field's entry in the help registry. */
  help?: string;
  inline?: boolean;
  /** Id for the hint span, so the box can point `aria-describedby` at it. */
  hintId?: string;
  /** A short grey line under the box ("age 62"), outside the label so the field's name stays
   * its label. */
  hint?: ReactNode;
  children: ReactNode;
}) {
  const field = (
    <FieldBody label={label} help={help} inline={inline}>
      {children}
    </FieldBody>
  );
  // A field given a hint keeps the wrapper while the hint is empty, so the box is not remounted
  // (and does not lose focus) when the hint appears.
  if (hint === undefined) return field;
  return (
    <div className="field-with-hint">
      {field}
      {hint !== null && hint !== "" && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
    </div>
  );
}

function FieldBody({
  label,
  help,
  inline,
  children,
}: {
  label: string;
  help?: string;
  inline?: boolean;
  children: ReactNode;
}) {
  // Browser validation (range, step) blocks a bad value silently. Show the reason next to the
  // field so the user can tell which field and why.
  const [problem, setProblem] = useState("");
  // A number box reports its own problem (see NumberInput), not through the browser's validity.
  const [numberProblem, setNumberProblem] = useState("");
  const errId = useId();
  const shownProblem = numberProblem || problem;
  const check = (e: SyntheticEvent) => {
    const el = e.target as HTMLInputElement;
    if (typeof el.validity?.valid !== "boolean") return;
    // A number box reports its own problem on blur. While typing, only "too big" is shown at once:
    // more typing cannot bring the number back into range.
    if (el.dataset.numberInput !== undefined) {
      setProblem(
        e.type === "input" && el.validity.rangeOverflow ? `Must be at most ${el.max}.` : "",
      );
      return;
    }
    setProblem(el.validity.valid ? "" : browserMessage(el));
  };
  // A required field the plan arrived without (a blank birth date) is flagged on load, and the
  // flag follows the value when it changes from outside (undo, a chat edit).
  const labelRef = useRef<HTMLLabelElement>(null);
  // After every render: the same message again leaves the state as it is, so this settles.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the field's value comes from children
  useEffect(() => {
    const el = labelRef.current?.querySelector<HTMLInputElement>("input[required]");
    if (!el || el.dataset.numberInput !== undefined) return;
    setProblem(el.validity.valid ? "" : browserMessage(el));
  });
  return (
    <WithHelp help={help} label={label}>
      <label
        ref={labelRef}
        className={`${inline ? "field inline" : "field"}${shownProblem ? " has-problem" : ""}`}
        onInput={check}
        onInvalidCapture={check}
        onBlurCapture={check}
      >
        <span>{label}</span>
        <FieldProblemContext.Provider value={{ errId, report: setNumberProblem }}>
          {children}
        </FieldProblemContext.Provider>
        {shownProblem && (
          <span id={errId} className="field-error" role="status">
            {shownProblem}
          </span>
        )}
      </label>
    </WithHelp>
  );
}

/** A checkbox with its label text, and an optional "?" beside it. */
export function Check({
  label,
  help,
  helpLabel,
  ariaLabel,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  help?: string;
  /** A shorter name for the "?" button when the label is long or built from data. */
  helpLabel?: string;
  ariaLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <WithHelp help={help} label={helpLabel ?? label}>
      <label className="check">
        <input
          type="checkbox"
          aria-label={ariaLabel}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
    </WithHelp>
  );
}

/** How often a money amount recurs, shown inside the box ("/yr", "/mo"); none for a one-off
 * amount or a balance. */
export type MoneyPer = "yr" | "mo";

/** The money box without its label: "$" in front, thousands separators while not focused, and
 * "/yr" or "/mo" at the end. Commits the decimal text ("11000.5"), or "" when blank and
 * `nullable`. */
export function MoneyBox({
  value,
  onChange,
  per,
  min = 0,
  disabled = false,
  nullable = false,
  placeholder,
  ...rest
}: {
  value: unknown;
  onChange: (v: string) => void;
  per?: MoneyPer;
  min?: number;
  disabled?: boolean;
  nullable?: boolean;
  placeholder?: string;
  "data-path"?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  return (
    <NumberInput
      {...rest}
      min={min}
      // Cents are allowed ("1896.20"): step 1 would mark them "Enter a whole number".
      step="any"
      grouped
      prefix="$"
      suffix={per && `/${per}`}
      disabled={disabled}
      nullable={nullable}
      placeholder={placeholder}
      // Whole dollars stored as "11000.00" show as "11000", like the boxes typed in by hand.
      value={value == null ? "" : String(value).replace(/\.00$/, "")}
      onValue={(_, text) => onChange(text)}
    />
  );
}

export function MoneyInput({
  label,
  help,
  hint,
  ...box
}: {
  label: string;
  value: unknown;
  onChange: (v: string) => void;
  per?: MoneyPer;
  disabled?: boolean;
  /** Blank is allowed and passed on as "" (default: a blank box is an error). */
  nullable?: boolean;
  help?: string;
  /** A visible line under the box; the box is described by it. */
  hint?: ReactNode;
  placeholder?: string;
}) {
  const hintId = useId();
  return (
    <Field label={label} help={help} hint={hint} hintId={hintId}>
      <MoneyBox {...box} aria-describedby={hint ? hintId : undefined} />
    </Field>
  );
}

/** The percent box without its label: typed as a percent ("6.5"), committed as the decimal
 * fraction ("0.065"), or "" when blank and `nullable`. */
export function PercentBox({
  value,
  onChange,
  min = -100,
  max = 100,
  nullable = false,
  placeholder,
  ...rest
}: {
  value: string | null | undefined;
  onChange: (v: string) => void;
  min?: number;
  max?: number;
  nullable?: boolean;
  placeholder?: string;
  "data-path"?: string;
  "aria-label"?: string;
}) {
  return (
    <NumberInput
      {...rest}
      step="any"
      min={min}
      max={max}
      suffix="%"
      nullable={nullable}
      placeholder={placeholder}
      value={toPercent(value)}
      onValue={(_, text) => onChange(text === "" ? "" : fromPercent(text))}
    />
  );
}

export function PercentInput({
  label,
  value,
  onChange,
  min = -100,
  nullable = false,
  help,
  placeholder,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string) => void;
  min?: number;
  nullable?: boolean;
  help?: string;
  placeholder?: string;
}) {
  return (
    <Field label={`${label} (%)`} help={help}>
      <PercentBox
        value={value}
        onChange={onChange}
        min={min}
        nullable={nullable}
        placeholder={placeholder}
      />
    </Field>
  );
}
