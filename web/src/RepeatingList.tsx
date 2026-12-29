import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Drawer from "./Drawer";

export interface ListColumn<T> {
  header: string;
  cell: (item: T, index: number, items: readonly T[]) => ReactNode;
  /** A number column: right-aligned (put the unit in the header). */
  numeric?: boolean;
}

const UNDO_MS = 5000;

/** Set by the form: recount the invalid fields. A list calls it after its rows or drawer change
 * (a change event only fires for typing, not for add, delete, undo or closing a drawer). */
export const RecountContext = createContext<() => void>(() => {});

/** Add as a draft: Add opens the drawer on `make()`, which is not in the list; nothing is written
 * until the footer's Add button, and Cancel, Esc or Close leave the list untouched. */
export interface DraftAdd<T, D> {
  /** The drawer title while drafting ("New segment"). */
  title: string;
  /** The footer's add button ("Add this segment"). */
  addText: string;
  make: () => D;
  render: (draft: D, set: (next: D) => void) => ReactNode;
  /** The item to add, or null while the draft is not complete (the add button is disabled). */
  toItem: (draft: D) => T | null;
}

/** A compact table of summary rows for a repeating list (accounts, properties, ...). Each row has
 * Edit / Duplicate / Delete (with a 5 second Undo) and optional Move up/down; Edit opens a side
 * drawer holding the caller's editor, which changes the item live (no OK/Cancel). */
export default function RepeatingList<T, D = never>({
  label,
  noun,
  items,
  onChange,
  columns,
  itemName,
  newItem,
  renderEditor,
  empty,
  types,
  addLabel,
  addDisabled = false,
  totals,
  warn,
  reorder = false,
  duplicate,
  sort,
  draft,
}: {
  /** Names the table ("Accounts"). */
  label: string;
  /** One item, lower case ("account"): used in button text. */
  noun: string;
  items: readonly T[];
  onChange: (items: T[]) => void;
  columns: ListColumn<T>[];
  /** The item's name for the row actions ("Edit Alex 401(k)") and the drawer title. */
  itemName: (item: T, index: number) => string;
  /** A new item with the caller's defaults; `type` is the picked type when `types` is given.
   * Not needed with `draft`. */
  newItem?: (type?: string) => T;
  /** The item's fields; `update` replaces the item (applied live). */
  renderEditor: (
    item: T,
    update: (next: T) => void,
    index: number,
    remove: () => void,
  ) => ReactNode;
  /** One line that says what the list is for; shown with the Add button when empty. */
  empty: string;
  /** Types to pick from when adding; renders a picker labelled `addLabel` instead of a button. */
  types?: [value: string, label: string][];
  addLabel?: string;
  /** Disable the Add control (for example, when the item needs something not set up yet). */
  addDisabled?: boolean;
  /** A totals row: one cell per column (null for none). */
  totals?: (items: readonly T[]) => ReactNode[] | null;
  /** A warning for a row (shown as "!" with the text as its title), or null. */
  warn?: (item: T) => string | null;
  /** Show Move up / Move down (only where the order means something). */
  reorder?: boolean;
  /** How to copy an item (default: a structured clone). */
  duplicate?: (item: T, items: readonly T[]) => T;
  /** Keep the list in a derived order (a timeline by start year); the open drawer follows its item. */
  sort?: (items: T[]) => T[];
  /** Add through a draft instead of appending `newItem()` at once. */
  draft?: DraftAdd<T, D>;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [drafting, setDrafting] = useState<{ value: D } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [undo, setUndo] = useState<{ item: T; index: number } | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const refocus = useRef<number | null>(null);
  const add = addLabel ?? `Add ${noun}`;
  const recount = useContext(RecountContext);

  useEffect(() => {
    if (undo === null) return;
    const t = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo]);

  // After the drawer closes, focus goes back to the row's Edit button.
  useEffect(() => {
    if (open === null && refocus.current !== null) {
      const i = refocus.current;
      refocus.current = null;
      table.current?.querySelector<HTMLElement>(`[data-edit="${i}"]`)?.focus();
    }
  });

  useEffect(() => recount());

  const close = () => {
    refocus.current = open;
    setOpen(null);
  };
  const commit = (next: T[]) => (sort ? sort(next) : next);
  const append = (item: T) => {
    const next = commit([...items, item]);
    onChange(next);
    setOpen(next.indexOf(item));
  };
  const remove = (i: number) => {
    setUndo({ item: items[i], index: i });
    setOpen(null);
    onChange(commit(items.filter((_, j) => j !== i)));
  };
  const restore = () => {
    if (!undo) return;
    const next = [...items];
    next.splice(Math.min(undo.index, next.length), 0, undo.item);
    onChange(commit(next));
    setUndo(null);
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...items];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
    if (open === i) setOpen(i + by);
    else if (open === i + by) setOpen(i);
  };
  const update = (i: number, item: T) => {
    const next = commit(items.map((x, j) => (j === i ? item : x)));
    onChange(next);
    if (sort) setOpen(next.indexOf(item));
  };
  const totalRow = items.length > 0 ? totals?.(items) : null;
  const current = open !== null && open < items.length ? open : null;

  return (
    <div className="repeating-list">
      {items.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <div className="table-wrap">
          <table ref={table} className="summary-table list-table" aria-label={label}>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.header} scope="col" className={c.numeric ? "num" : undefined}>
                    {c.header}
                  </th>
                ))}
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, i) => {
                const name = itemName(item, i);
                const warning = warn?.(item) ?? null;
                return (
                  <tr key={i} aria-current={current === i ? "true" : undefined}>
                    {columns.map((c, j) => (
                      <td key={c.header} className={c.numeric ? "num" : undefined}>
                        {c.cell(item, i, items)}
                        {j === 0 && warning && (
                          <span
                            className="row-warning"
                            role="img"
                            title={warning}
                            aria-label={`Warning: ${warning}`}
                            data-row-invalid={current === i ? undefined : ""}
                          >
                            !
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="row-actions">
                      <button
                        type="button"
                        className="secondary"
                        data-edit={i}
                        aria-label={`Edit ${name}`}
                        onClick={() => setOpen(i)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        aria-label={`Duplicate ${name}`}
                        onClick={() =>
                          append(duplicate ? duplicate(item, items) : structuredClone(item))
                        }
                      >
                        Duplicate
                      </button>
                      {reorder && (
                        <>
                          <button
                            type="button"
                            className="secondary"
                            aria-label={`Move ${name} up`}
                            disabled={i === 0}
                            onClick={() => move(i, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            aria-label={`Move ${name} down`}
                            disabled={i === items.length - 1}
                            onClick={() => move(i, 1)}
                          >
                            ↓
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        aria-label={`Delete ${name}`}
                        onClick={() => remove(i)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {totalRow && (
              <tfoot>
                <tr>
                  {totalRow.map((c, j) => (
                    <td key={j} className={columns[j]?.numeric ? "num" : undefined}>
                      {c}
                    </td>
                  ))}
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      {undo && (
        <p className="muted undo-toast" role="status">
          Deleted {itemName(undo.item, undo.index)}.{" "}
          <button type="button" className="link" onClick={restore}>
            Undo
          </button>
        </p>
      )}
      {types ? (
        <label className="field">
          <span>{add}</span>
          <select
            disabled={addDisabled}
            value=""
            onChange={(e) => {
              if (e.target.value && newItem) append(newItem(e.target.value));
            }}
          >
            <option value="">Choose a type…</option>
            {types.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <button
          type="button"
          className="secondary"
          ref={addButton}
          disabled={addDisabled}
          onClick={() => {
            if (!draft) return newItem && append(newItem());
            setOpen(null);
            setDrafting({ value: draft.make() });
          }}
        >
          {add}
        </button>
      )}
      {draft && drafting && (
        <DraftDrawer
          draft={draft}
          value={drafting.value}
          onSet={(value) => setDrafting({ value })}
          onClose={(item) => {
            setDrafting(null);
            if (item !== null) onChange(commit([...items, item]));
            addButton.current?.focus();
          }}
        />
      )}
      {current !== null && (
        <Drawer title={itemName(items[current], current)} onClose={close}>
          {renderEditor(
            items[current],
            (next) => update(current, next),
            current,
            () => remove(current),
          )}
        </Drawer>
      )}
    </div>
  );
}

function DraftDrawer<T, D>({
  draft,
  value,
  onSet,
  onClose,
}: {
  draft: DraftAdd<T, D>;
  value: D;
  onSet: (next: D) => void;
  /** The item to add, or null to cancel. */
  onClose: (item: T | null) => void;
}) {
  const item = draft.toItem(value);
  return (
    <Drawer title={draft.title} onClose={() => onClose(null)}>
      {draft.render(value, onSet)}
      <div className="drawer-foot">
        <button type="button" className="secondary" onClick={() => onClose(null)}>
          Cancel
        </button>
        <button type="button" disabled={item === null} onClick={() => onClose(item)}>
          {draft.addText}
        </button>
      </div>
    </Drawer>
  );
}
