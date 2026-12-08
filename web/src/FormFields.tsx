import { useState, type ReactNode, type SyntheticEvent } from "react";
import { fromPercent, toPercent } from "./format";
import HelpTip from "./HelpTip";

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
  children,
}: {
  label: string;
  /** Id of the field's entry in the help registry. */
  help?: string;
  inline?: boolean;
  children: ReactNode;
}) {
  // Browser validation (range, step) blocks a bad value silently. Show the reason next to the
  // field so the user can tell which field and why.
  const [problem, setProblem] = useState("");
  const check = (e: SyntheticEvent) => {
    const el = e.target as HTMLInputElement;
    if (typeof el.validity?.valid !== "boolean") return;
    setProblem(el.validity.valid ? "" : el.validationMessage || "This value is not allowed.");
  };
  return (
    <WithHelp help={help} label={label}>
      <label
        className={`${inline ? "field inline" : "field"}${problem ? " has-problem" : ""}`}
        onInputCapture={check}
        onInvalidCapture={check}
        onBlurCapture={check}
      >
        <span>{label}</span>
        {children}
        {problem && (
          <span className="field-error" role="status">
            {problem}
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

export function MoneyInput({
  label,
  value,
  onChange,
  disabled = false,
  help,
}: {
  label: string;
  value: unknown;
  onChange: (v: string) => void;
  disabled?: boolean;
  help?: string;
}) {
  return (
    <Field label={label} help={help}>
      <input
        type="number"
        min={0}
        step={1}
        inputMode="decimal"
        disabled={disabled}
        value={value == null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? "0" : e.target.value)}
      />
    </Field>
  );
}

export function PercentInput({
  label,
  value,
  onChange,
  min = -100,
  help,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string) => void;
  min?: number;
  help?: string;
}) {
  return (
    <Field label={`${label} (%)`} help={help}>
      <input
        type="number"
        step="any"
        min={min}
        max={100}
        value={toPercent(value)}
        onChange={(e) => onChange(fromPercent(e.target.value))}
      />
    </Field>
  );
}
