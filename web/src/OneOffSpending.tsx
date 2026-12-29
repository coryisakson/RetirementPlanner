import { useState } from "react";
import type { OneOffSpending, Scenario } from "./api";
import { planEnd } from "./costWarnings";
import { Field, MoneyBox, MoneyInput } from "./FormFields";
import { fromPercent, isAmount, money } from "./format";
import NumberInput, { useNumberBlocked } from "./NumberInput";
import RepeatingList from "./RepeatingList";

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
  endYear,
  onAdd,
}: {
  startYear: number;
  /** The plan's last year, when it is known (a birth date is entered). */
  endYear?: number;
  /** Returns the years skipped because they already had an item. */
  onAdd: (generated: OneOffSpending[]) => number[];
}) {
  const [from, setFrom] = useState(String(startYear));
  const [to, setTo] = useState(String(Math.min(startYear + 2, endYear ?? Infinity)));
  const [first, setFirst] = useState("");
  const [growth, setGrowth] = useState("0");
  const [label, setLabel] = useState("");
  const [message, setMessage] = useState("");
  const blocked = useNumberBlocked();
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
        <Field label="Start year" help="oneoff.repeat_years">
          <NumberInput
            min={startYear}
            max={endYear}
            inputMode="numeric"
            value={from}
            onValue={(_, text) => setFrom(text)}
          />
        </Field>
        <Field label="End year" help="oneoff.repeat_end">
          <NumberInput
            min={startYear}
            max={endYear}
            inputMode="numeric"
            value={to}
            onValue={(_, text) => setTo(text)}
          />
        </Field>
        <MoneyInput
          label="First-year amount (that year's dollars)"
          help="oneoff.repeat_amount"
          value={first}
          onChange={setFirst}
        />
        <Field label="Yearly growth (%)" help="oneoff.repeat_growth">
          <NumberInput
            step="any"
            min={-100}
            max={100}
            suffix="%"
            value={growth}
            onValue={(_, text) => setGrowth(text)}
          />
        </Field>
        <Field label="Label (optional)">
          <input value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
      </div>
      <button type="button" className="secondary" disabled={!!problem || blocked} onClick={add}>
        Add one item per year
      </button>
      <p className="muted help" role="status">
        {problem || message}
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
  const total = items.reduce((s, o) => s + Number(o.amount), 0);
  const nextYear = items.length ? Math.max(...items.map((o) => o.year)) + 1 : scenario.start_year;
  return (
    <fieldset className="one-off">
      <legend>One-time spending items</legend>
      <p className="muted help">
        Extra spending in a single year (a car, a roof). New items are in today&apos;s dollars and
        are raised with inflation to their year; items saved earlier stay in their own year&apos;s
        dollars.
      </p>
      <RepeatingList<OneOffSpending>
        label="One-time spending items"
        noun="item"
        addLabel="Add item"
        items={items}
        onChange={onChange}
        itemName={(o) => `${o.label || "One-time item"} (${o.year})`}
        columns={[
          { header: "Year", cell: (o) => o.year },
          { header: "Label", cell: (o) => o.label || "—" },
          {
            header: "Amount",
            cell: (o) => money(Number(o.amount)) + (o.todays_dollars ? " today" : ""),
            numeric: true,
          },
        ]}
        warn={(o) =>
          !Number.isFinite(Number(o.amount)) || Number(o.amount) < 0
            ? "The amount is not a dollar amount of $0 or more"
            : null
        }
        empty="No one-time items."
        newItem={() => ({ year: nextYear, amount: "", label: "", todays_dollars: true })}
        ready={(o) => isAmount(o.amount) && Number.isInteger(o.year)}
        duplicate={(o) => ({ ...o, year: nextYear })}
        renderEditor={(o, update, i) => (
          <>
            <Field label="Year" help="oneoff.year">
              <NumberInput
                inputMode="numeric"
                aria-label={`Year of item ${i + 1}`}
                value={o.year}
                onValue={(n) => update({ ...o, year: n })}
              />
            </Field>
            <Field
              label={o.todays_dollars ? "Amount (today's dollars)" : "Amount (that year's dollars)"}
              help="oneoff.amount"
            >
              <MoneyBox
                aria-label={`Amount of item ${i + 1}`}
                value={o.amount}
                onChange={(v) => update({ ...o, amount: v })}
              />
            </Field>
            <label className="check">
              <input
                type="checkbox"
                checked={!!o.todays_dollars}
                onChange={(e) => update({ ...o, todays_dollars: e.target.checked })}
              />
              Amount is in today&apos;s dollars (raised with inflation to its year)
            </label>
            <Field label="Label">
              <input
                aria-label={`Label of item ${i + 1}`}
                placeholder="(no label)"
                value={o.label ?? ""}
                onChange={(e) => update({ ...o, label: e.target.value })}
              />
            </Field>
          </>
        )}
      />
      {items.length > 0 && (
        <p className="muted help">
          {items.length} item{items.length === 1 ? "" : "s"}, {money(total)} in total as entered
          (today&apos;s dollars or each item&apos;s own year, as marked).
        </p>
      )}
      <RepeatHelper
        startYear={scenario.start_year}
        endYear={planEnd(scenario)}
        onAdd={(generated) => {
          const merged = mergeRepeat(items, generated);
          if (merged.items.length !== items.length) onChange(merged.items);
          return merged.skipped;
        }}
      />
    </fieldset>
  );
}
