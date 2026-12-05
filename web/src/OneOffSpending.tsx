import { useState } from "react";
import type { OneOffSpending, Scenario } from "./api";
import { fromPercent, money } from "./format";

/** One item per year from `start` to `end` inclusive: year 1 is `first` (nominal dollars), each
 * later year grows by `growth` (a fraction, "0.03"). Amounts are rounded to cents once, from the
 * first amount, so a run matches `first x (1 + growth)^n` however long it is. */
export function repeatItems(
  start: number,
  end: number,
  first: number,
  growth: number,
  label = "",
): OneOffSpending[] {
  const items: OneOffSpending[] = [];
  for (let year = start; year <= end; year++) {
    const cents = Math.round(first * 100 * (1 + growth) ** (year - start));
    items.push({ year, amount: (cents / 100).toFixed(2), label });
  }
  return items;
}

/** Add `generated` to `items`, skipping every year that already has an item (existing items are
 * never overwritten). Returns the new list and the years skipped. */
export function mergeRepeat(
  items: readonly OneOffSpending[],
  generated: readonly OneOffSpending[],
): { items: OneOffSpending[]; skipped: number[] } {
  const taken = new Set(items.map((o) => o.year));
  const skipped = generated.filter((g) => taken.has(g.year)).map((g) => g.year);
  return { items: [...items, ...generated.filter((g) => !taken.has(g.year))], skipped };
}

const MAX_REPEAT_YEARS = 100;

function RepeatHelper({
  startYear,
  onAdd,
}: {
  startYear: number;
  /** Returns the years skipped because they already had an item. */
  onAdd: (generated: OneOffSpending[]) => number[];
}) {
  const [from, setFrom] = useState(String(startYear));
  const [to, setTo] = useState(String(startYear + 2));
  const [first, setFirst] = useState("");
  const [growth, setGrowth] = useState("0");
  const [label, setLabel] = useState("");
  const [message, setMessage] = useState("");
  const start = Number(from);
  const end = Number(to);
  const amount = Number(first);
  const problem =
    !Number.isInteger(start) || !Number.isInteger(end) || !from || !to
      ? "Enter a start and end year."
      : end < start
        ? "The end year is before the start year."
        : end - start + 1 > MAX_REPEAT_YEARS
          ? `At most ${MAX_REPEAT_YEARS} years at a time.`
          : !first || !Number.isFinite(amount) || amount <= 0
            ? "Enter a first-year amount above $0."
            : !Number.isFinite(Number(growth))
              ? "Enter a growth rate."
              : "";
  const add = () => {
    const generated = repeatItems(start, end, amount, Number(fromPercent(growth)), label);
    const skipped = onAdd(generated);
    const added = generated.length - skipped.length;
    setMessage(
      `Added ${added} item${added === 1 ? "" : "s"}` +
        (skipped.length
          ? `; skipped ${skipped.join(", ")} (already ${skipped.length === 1 ? "has an item" : "have items"}: edit or remove ${skipped.length === 1 ? "it" : "them"} first)`
          : "") +
        ".",
    );
  };
  return (
    <fieldset className="repeat-helper">
      <legend>Repeat an item</legend>
      <div className="repeat-fields">
        <label className="field">
          <span>Start year</span>
          <input type="number" step={1} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          <span>End year</span>
          <input type="number" step={1} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="field">
          <span>First-year amount (nominal $)</span>
          <input
            type="number"
            min={0}
            step={1}
            inputMode="decimal"
            value={first}
            onChange={(e) => setFirst(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Yearly growth (%)</span>
          <input
            type="number"
            step={0.1}
            min={-100}
            max={100}
            value={growth}
            onChange={(e) => setGrowth(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Label (optional)</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
      </div>
      <button type="button" className="secondary" disabled={!!problem} onClick={add}>
        Add one item per year
      </button>
      <p className="muted help" role="status">
        {problem || message}
      </p>
      <p className="muted help">
        One item per year from start to end, inclusive; each year&apos;s amount is the first amount
        grown by the rate (nominal dollars). Years that already have an item are skipped, never
        overwritten.
      </p>
    </fieldset>
  );
}

/** The plan's one-time spending items (nominal dollars of their year, on top of the annual
 * spending). A scenario without `one_off` is not given one until an item is added. */
export default function OneOffSpendingFields({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (one_off: OneOffSpending[]) => void;
}) {
  const items = scenario.spending.one_off ?? [];
  const setItem = (i: number, patch: Partial<OneOffSpending>) =>
    onChange(items.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const total = items.reduce((s, o) => s + Number(o.amount), 0);
  const nextYear = items.length ? Math.max(...items.map((o) => o.year)) + 1 : scenario.start_year;
  return (
    <fieldset className="one-off">
      <legend>One-time spending items</legend>
      <p className="muted help">
        Extra spending in a single year (a car, a wedding, a roof), in that year&apos;s nominal
        dollars, added on top of the annual spending. The tax engine decides which accounts pay for
        it.
      </p>
      {items.length === 0 ? (
        <p className="muted">No one-time items.</p>
      ) : (
        <table className="mini one-off-items" aria-label="One-time spending items">
          <thead>
            <tr>
              <th scope="col">Year</th>
              <th scope="col">Amount (nominal $)</th>
              <th scope="col">Label</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((o, i) => (
              <tr key={i}>
                <td>
                  <input
                    type="number"
                    step={1}
                    aria-label={`Year of item ${i + 1}`}
                    value={o.year}
                    onChange={(e) => setItem(i, { year: Math.trunc(Number(e.target.value)) })}
                  />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="decimal"
                    aria-label={`Amount of item ${i + 1}`}
                    value={o.amount}
                    onChange={(e) =>
                      setItem(i, { amount: e.target.value === "" ? "0" : e.target.value })
                    }
                  />
                </td>
                <td>
                  <input
                    aria-label={`Label of item ${i + 1}`}
                    placeholder="(no label)"
                    value={o.label ?? ""}
                    onChange={(e) => setItem(i, { label: e.target.value })}
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Remove item ${i + 1} (${o.year})`}
                    onClick={() => onChange(items.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {items.length > 0 && (
        <p className="muted help">
          {items.length} item{items.length === 1 ? "" : "s"}, {money(total)} in total (nominal, not
          inflation-adjusted).
        </p>
      )}
      <button
        type="button"
        className="secondary"
        onClick={() => onChange([...items, { year: nextYear, amount: "0", label: "" }])}
      >
        Add item
      </button>
      <RepeatHelper
        startYear={scenario.start_year}
        onAdd={(generated) => {
          const merged = mergeRepeat(items, generated);
          if (merged.items.length !== items.length) onChange(merged.items);
          return merged.skipped;
        }}
      />
    </fieldset>
  );
}
