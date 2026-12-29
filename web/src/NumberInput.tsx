import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactElement,
} from "react";
import { fieldName, rangeText } from "./issues";
import {
  blockedMessage,
  FieldProblemContext,
  setNumberError,
  useNumberErrors,
} from "./numberErrors";
import { RecountContext } from "./RepeatingList";

type Parsed = { kind: "blank" } | { kind: "bad" } | { kind: "ok"; n: number };

/** What the box holds: blank, a number, or text that is not one. */
function parseText(raw: string): Parsed {
  const t = raw.trim();
  if (t === "") return { kind: "blank" };
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return { kind: "bad" };
  return { kind: "ok", n: Number(t) };
}

/** "007" -> "7", "+5" -> "5", ".5" -> "0.5", "1." -> "1"; a typed 0 stays "0". */
function normalise(raw: string): string {
  const t = raw.trim();
  if (/e/i.test(t)) return String(Number(t));
  const sign = t.startsWith("-") ? "-" : "";
  const [whole = "", frac] = t.replace(/^[+-]/, "").split(".");
  const w = whole.replace(/^0+(?=\d)/, "") || "0";
  const out = frac ? `${w}.${frac}` : w;
  return Number(out) === 0 ? out : `${sign}${out}`;
}

const keyOf = (v: number | string | null | undefined) => (v == null ? "" : String(v));

/** "11000.5" -> "11,000.5"; anything that is not a plain number stays as it is. */
export function groupDigits(text: string): string {
  const g = /^(-?)(\d+)(\.\d*)?$/.exec(text.trim());
  if (!g) return text;
  return `${g[1]}${g[2].replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${g[3] ?? ""}`;
}

const sameNumber = (a: string, b: string) => {
  const pa = parseText(a);
  const pb = parseText(b);
  if (pa.kind === "blank" || pb.kind === "blank") return pa.kind === pb.kind;
  return pa.kind === "ok" && pb.kind === "ok" && pa.n === pb.n;
};

interface Bounds {
  min?: number;
  max?: number;
}

/** Why `n` is outside the allowed range, in the browser's words; null when it is inside. (The
 * step only sets how the arrows move: money boxes take cents although their step is 1.) */
function rangeProblem(n: number, { min, max }: Bounds): string | null {
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) return rangeText(min, max);
  return null;
}

/** "Retirement age (years)" -> "Retirement age": the name used in "<name> is required". */
const shortName = (label: string) => label.replace(/\s*\([^)]*\)\s*$/, "").trim() || "This field";

type BaseProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type" | "min" | "max" | "step"
> & {
  /** The model's value; the box follows it when it changes from outside (undo, load, preset). */
  value: number | string | null | undefined;
  min?: number;
  max?: number;
  step?: number | "any";
  /** On blur, move an out-of-range number to the nearest limit (the box shows it) instead of
   * reporting an error. For fields where that clamping is deliberate. */
  clamp?: boolean;
  /** Never send a number outside min..max to the model (the default sends it, so the rest of
   * the form can flag it). The box still shows the error. */
  strict?: boolean;
  /** The field's name for messages; by default read from the surrounding label. */
  label?: string;
  /** Unit text shown inside the box, before and after the number ("$", "/yr", "%"). */
  prefix?: string;
  suffix?: string;
  /** Show thousands separators while the box is not focused ("11,000"). */
  grouped?: boolean;
};

/** `onValue` gets each complete, allowed number as it is typed (`text` is its decimal text, for
 * models that keep numbers as strings). */
export type NumberInputProps = BaseProps &
  (
    | {
        /** Blank is a value: an emptied box commits null. */
        nullable: true;
        onValue: (n: number | null, text: string) => void;
      }
    | {
        /** A blank box is an error and is never turned into 0 or any other number. */
        nullable?: false;
        onValue: (n: number, text: string) => void;
      }
  );

/** The one number box. It keeps what is typed while focused (empty, "-", "1." and "007" all stay
 * as typed), commits only complete allowed numbers to the model, and on blur tidies the text or
 * shows an inline error; it never replaces what was typed with another number. */
function NumberInputImpl({
  value,
  onValue: commitTo,
  nullable = false,
  min,
  max,
  step,
  clamp = false,
  strict = false,
  label,
  prefix,
  suffix,
  grouped = false,
  onBlur,
  onFocus,
  disabled,
  ...rest
}: BaseProps & { nullable?: boolean; onValue: unknown }) {
  const onValue = commitTo as (n: number | null, text: string) => void;
  const ownErrId = useId();
  const field = useContext(FieldProblemContext);
  const errId = field?.errId ?? ownErrId;
  const ref = useRef<HTMLInputElement>(null);
  const recount = useContext(RecountContext);
  const bounds: Bounds = { min, max };
  const [text, setText] = useState(keyOf(value));
  const [prevKey, setPrevKey] = useState(keyOf(value));
  /** The user emptied the box. A box that is blank from the start is not an error, unless the
   * model holds null for it (a required value missing from an imported or chat-edited plan). */
  const [cleared, setCleared] = useState(false);
  /** The box holds something a number box cannot read (such as "-"): its value reads as "". */
  const [unreadable, setUnreadable] = useState(false);
  const [touched, setTouched] = useState(false);
  const [editing, setEditing] = useState(false);
  const [focused, setFocused] = useState(false);
  const [name, setName] = useState(label ?? "");

  // The model changed. Follow it unless it is the very number the box already holds.
  const key = keyOf(value);
  if (key !== prevKey) {
    setPrevKey(key);
    if (!sameNumber(key, text)) {
      setText(key);
      setCleared(false);
      setUnreadable(false);
      setTouched(false);
    }
  }

  const parsed = unreadable ? ({ kind: "bad" } as const) : parseText(text);
  const labelText = shortName(label ?? name);
  let problem: string | null = null;
  if (!disabled) {
    if (parsed.kind === "blank") {
      if ((cleared || value === null) && !nullable) problem = `${labelText} is required`;
    } else if (parsed.kind === "bad") problem = "Enter a number.";
    else problem = rangeProblem(parsed.n, bounds);
  }
  // Reported once the user leaves the box (they may be part-way through typing a number), and at
  // once for what the plan arrived with, so a loaded plan is checked without touching each box.
  const shown = problem !== null && !editing;
  // A required value the plan arrived without: the server refuses it, so it blocks like an edit.
  const missing = parsed.kind === "blank" && value === null && !nullable && !disabled;
  const reported = touched || missing;

  useEffect(() => {
    if (label === undefined && ref.current) setName(fieldName(ref.current, false));
  }, [label]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.setCustomValidity(problem ?? "");
    if (problem && reported) el.closest("details")?.setAttribute("open", "");
    recount();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recount when the problem changes
  }, [problem, reported]);

  // The error is shared with the page (buttons, results) only for what the user changed.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setNumberError(
      ownErrId,
      problem && reported ? { label: labelText, message: problem, el } : null,
    );
  }, [ownErrId, problem, reported, labelText]);
  useEffect(() => () => setNumberError(ownErrId, null), [ownErrId]);

  // Inside a Field the field shows the message (and outlines itself); otherwise the box does.
  const report = field?.report;
  const message = shown ? problem : null;
  useEffect(() => {
    report?.(message ?? "");
    return () => report?.("");
  }, [report, message]);

  const commit = (n: number, raw: string) => onValue(n, normalise(raw));

  const edit = (raw: string, badInput: boolean) => {
    setText(raw);
    setUnreadable(badInput);
    setEditing(true);
    setTouched(true);
    if (badInput) {
      setCleared(false);
      return;
    }
    const p = parseText(raw);
    if (p.kind === "blank") {
      if (nullable) {
        setCleared(false);
        onValue(null, "");
      } else setCleared(true);
      return;
    }
    setCleared(false);
    if (p.kind !== "ok") return;
    // "1." is on the way to "1.5", and "6" on the way to "65" in a box that starts at 50: wait.
    const onTheWay =
      raw.trim().endsWith(".") ||
      (min !== undefined && p.n >= 0 && p.n < min && !raw.includes(".") && !/e/i.test(raw));
    if (!onTheWay && !(strict && rangeProblem(p.n, bounds) !== null)) commit(p.n, raw);
  };

  const finish = () => {
    setEditing(false);
    if (parsed.kind === "blank") {
      if (nullable) onValue(null, "");
      return;
    }
    if (parsed.kind === "bad") return;
    let n = parsed.n;
    if (clamp) {
      if (min !== undefined) n = Math.max(min, n);
      if (max !== undefined) n = Math.min(max, n);
    }
    if (rangeProblem(n, bounds) !== null) return;
    const tidy = normalise(n === parsed.n ? text : String(n));
    setText(tidy);
    // Commit what the box now says if the model does not hold it yet ("1.", or a clamped number).
    if (!sameNumber(keyOf(value), tidy)) commit(n, tidy);
  };

  // A number box cannot show "11,000": while it is not focused, the grouped text is drawn over
  // it (from `data-shown`, by CSS) and the box's own digits are hidden. The box keeps the plain
  // number, so its value, range and step stay what the browser and assistive tech read.
  const groupedText = groupDigits(text);
  const showGrouped = grouped && !focused && groupedText !== text && !disabled;
  const box = (
    <input
      inputMode="decimal"
      {...rest}
      ref={ref}
      type="number"
      data-number-input=""
      disabled={disabled}
      value={text}
      min={min}
      max={max}
      step={step}
      className={
        [
          rest.className,
          prefix && "has-prefix",
          suffix && "has-suffix",
          showGrouped && "shows-grouped",
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      style={
        suffix ? { ...rest.style, paddingRight: `calc(${suffix.length}ch + 0.9rem)` } : rest.style
      }
      aria-invalid={shown ? true : undefined}
      aria-describedby={shown ? errId : rest["aria-describedby"]}
      onChange={(e) => edit(e.target.value, e.target.validity.badInput)}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      // A wheel over a focused number box would change the value: leave the box instead, so the
      // page scrolls and the number stays as typed.
      onWheel={(e) => {
        if (document.activeElement === e.currentTarget) e.currentTarget.blur();
      }}
      onBlur={(e) => {
        setFocused(false);
        finish();
        onBlur?.(e);
      }}
    />
  );

  return (
    <>
      {prefix || suffix || grouped ? (
        // The units and the grouped number are drawn by CSS from these attributes, so they stay
        // out of the label's text (the field's name is its label).
        <span className="affix" data-prefix={prefix} data-suffix={suffix}>
          {box}
          {showGrouped && (
            <span
              className={prefix ? "affix-shown after-prefix" : "affix-shown"}
              data-shown={groupedText}
              aria-hidden="true"
            />
          )}
        </span>
      ) : (
        box
      )}
      {shown && !field && (
        <span id={errId} className="field-error" role="status">
          {problem}
        </span>
      )}
    </>
  );
}

const NumberInput = NumberInputImpl as {
  (props: BaseProps & Extract<NumberInputProps, { nullable: true }>): ReactElement;
  (props: BaseProps & Extract<NumberInputProps, { nullable?: false }>): ReactElement;
  /** For a wrapper that passes `nullable` on as a flag: the callback must accept null. */
  (
    props: BaseProps & { nullable: boolean; onValue: (n: number | null, text: string) => void },
  ): ReactElement;
};
export default NumberInput;

/** Says, beside a Save or Run button, which boxes block it. Nothing when all are fine. */
export function BlockedNote({ what }: { what: string }) {
  const errors = useNumberErrors();
  if (errors.length === 0) return null;
  return (
    <span className="field-error blocked-note" role="alert">
      {what} is blocked. {blockedMessage(errors)}
    </span>
  );
}

/** Marks results that were computed without a box the user has blanked or mistyped. */
export function StaleResultsNote() {
  const errors = useNumberErrors();
  if (errors.length === 0) return null;
  return (
    <p className="field-error stale-results" role="alert">
      These results do not reflect {errors.map((e) => e.label).join(", ")}: the box is blank or
      invalid, so the last good value is used. {blockedMessage(errors)}
    </p>
  );
}

/** True while any number box has an error the user has not fixed. */
export function useNumberBlocked(): boolean {
  return useNumberErrors().length > 0;
}
