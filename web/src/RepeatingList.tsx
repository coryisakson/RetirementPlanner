import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Drawer from "./Drawer";
import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";

export interface ListColumn<T> {
  header: string;
  cell: (item: T, index: number, items: readonly T[]) => ReactNode;
  /** A number column: right-aligned (put the unit in the header). */
  numeric?: boolean;
}

/** How long "Deleted … Undo" stays (input-screens.md IP12: 10 s or until the next delete). */
export const UNDO_MS = 10000;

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
 * Edit / Duplicate / Delete (with a 10 second Undo) and optional Move up/down; Edit opens a side
 * drawer holding the caller's editor, which changes the item live, with Delete / Done and an
 * "Undo changes to this item" in its footer. Add opens the same editor on a new item that is a
 * draft (input-screens.md §14): nothing is written until the footer's Add, and Cancel, Esc or
 * Close leave the list untouched. */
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
  chooser,
  addLabel,
  addDisabled = false,
  totals,
  warn,
  reorder = false,
  duplicate,
  sort,
  draft,
  ready,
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
   * It is a draft until the user presses Add. Not needed with `draft`. */
  newItem?: (type?: string) => T;
  /** Whether a new item is complete enough to add (default: always); Add is disabled until then. */
  ready?: (item: T) => boolean;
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
  types?: [value: string, label: string, hint?: string][];
  /** With `types`: a button opens a chooser (a question, then each type with its hint) instead of
   * a select; nothing is created until the editor's Add. `note` is a line under the choices. */
  chooser?: { question: string; note?: string };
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
  duplicate?: ((item: T, items: readonly T[]) => T) | null;
  /** Keep the list in a derived order (a timeline by start year); the open drawer follows its item. */
  sort?: (items: T[]) => T[];
  /** Add through a draft instead of appending `newItem()` at once. */
  draft?: DraftAdd<T, D>;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [drafting, setDrafting] = useState<{ value: D } | null>(null);
  /** A new item being filled in (not in the list yet). */
  const [fresh, setFresh] = useState<{ item: T } | null>(null);
  /** The open item as it was when its drawer opened, for "Undo changes to this item". */
  const [snapshot, setSnapshot] = useState<T | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const typePicker = useRef<HTMLSelectElement>(null);
  const [undo, setUndo] = useState<{ item: T; index: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const phone = useMediaQuery(PHONE_QUERY);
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
      root.current?.querySelector<HTMLElement>(`[data-edit="${i}"]`)?.focus();
    }
  });

  useEffect(() => recount());

  const close = () => {
    refocus.current = open;
    setOpen(null);
  };
  const commit = (next: T[]) => (sort ? sort(next) : next);
  const openItem = (i: number, item: T) => {
    setFresh(null);
    setDrafting(null);
    setSnapshot(structuredClone(item));
    setOpen(i);
  };
  const append = (item: T) => {
    const next = commit([...items, item]);
    onChange(next);
    openItem(next.indexOf(item), item);
  };
  const startNew = (type?: string) => {
    if (!newItem) return;
    setOpen(null);
    setFresh({ item: newItem(type) });
  };
  const endNew = (item: T | null) => {
    setFresh(null);
    if (item !== null) onChange(commit([...items, item]));
    (addButton.current ?? typePicker.current)?.focus();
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
    <div className="repeating-list" ref={root}>
      {items.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : phone ? (
        <ul className="card-list" aria-label={label}>
          {items.map((item, i) => {
            const name = itemName(item, i);
            const warning = warn?.(item) ?? null;
            const lead = columns.findIndex((c, j) => j > 0 && c.numeric);
            return (
              <li key={i} className="list-card" aria-current={current === i ? "true" : undefined}>
                <button
                  type="button"
                  className="list-card-open"
                  data-edit={i}
                  aria-label={`Edit ${name}`}
                  onClick={() => openItem(i, item)}
                >
                  <span className="list-card-top">
                    <strong>{columns[0]?.cell(item, i, items)}</strong>
                    {lead > 0 && <span className="num">{columns[lead].cell(item, i, items)}</span>}
                  </span>
                  <span className="list-card-rest muted">
                    {columns.map((c, j) =>
                      j === 0 || j === lead ? null : <span key={j}>{c.cell(item, i, items)}</span>,
                    )}
                  </span>
                </button>
                {warning && (
                  <p
                    className="list-card-warning"
                    data-row-invalid={current === i ? undefined : ""}
                  >
                    {warning}
                  </p>
                )}
                {reorder && (
                  <span className="list-card-move">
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
                  </span>
                )}
              </li>
            );
          })}
          {totalRow && (
            <li className="list-card list-card-total">
              {totalRow.map((c, j) => (c === null || c === "" ? null : <span key={j}>{c}</span>))}
            </li>
          )}
        </ul>
      ) : (
        <div className="table-wrap">
          <table className="summary-table list-table" aria-label={label}>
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
                        onClick={() => openItem(i, item)}
                      >
                        Edit
                      </button>
                      {duplicate !== null && (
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
                      )}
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
        <p className="undo-toast snackbar" role="status">
          Deleted {itemName(undo.item, undo.index)}.{" "}
          <button type="button" className="link" onClick={restore}>
            Undo
          </button>
        </p>
      )}
      {types && chooser ? (
        <>
          <button
            type="button"
            className="secondary"
            ref={addButton}
            disabled={addDisabled}
            aria-expanded={choosing}
            onClick={() => setChoosing(!choosing)}
          >
            {add}
          </button>
          {choosing && (
            <div role="group" aria-label={chooser.question} className="type-chooser">
              <p>
                <strong>{chooser.question}</strong>
              </p>
              <ul className="plain-list">
                {types.map(([v, l, hint]) => (
                  <li key={v}>
                    <button
                      type="button"
                      className="secondary"
                      data-kind={v}
                      onClick={() => {
                        setChoosing(false);
                        startNew(v);
                      }}
                    >
                      {l}
                    </button>
                    {hint && <span className="muted small"> {hint}</span>}
                  </li>
                ))}
              </ul>
              {chooser.note && <p className="muted small">{chooser.note}</p>}
              <button type="button" className="link" onClick={() => setChoosing(false)}>
                Cancel
              </button>
            </div>
          )}
        </>
      ) : types ? (
        <label className="field">
          <span>{add}</span>
          <select
            ref={typePicker}
            disabled={addDisabled}
            value=""
            onChange={(e) => {
              if (e.target.value) startNew(e.target.value);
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
            if (!draft) return startNew();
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
      {fresh && (
        <AddDrawer
          title={`New ${noun}`}
          addText={`Add ${noun}`}
          canAdd={ready ? ready(fresh.item) : true}
          onCancel={() => endNew(null)}
          onAdd={() => endNew(fresh.item)}
        >
          {renderEditor(
            fresh.item,
            (item) => setFresh({ item }),
            items.length,
            () => setFresh(null),
          )}
        </AddDrawer>
      )}
      {current !== null && (
        <Drawer title={itemName(items[current], current)} onClose={close}>
          {renderEditor(
            items[current],
            (next) => update(current, next),
            current,
            () => remove(current),
          )}
          <EditFoot
            noun={noun}
            changed={
              snapshot !== null && JSON.stringify(snapshot) !== JSON.stringify(items[current])
            }
            onUndo={() => snapshot !== null && update(current, structuredClone(snapshot))}
            onDelete={() => remove(current)}
            onDuplicate={
              phone && duplicate !== null
                ? () =>
                    append(
                      duplicate
                        ? duplicate(items[current], items)
                        : structuredClone(items[current]),
                    )
                : undefined
            }
            onDone={close}
          />
        </Drawer>
      )}
    </div>
  );
}

/** An existing item's footer: edits apply as typed; Delete on the left, Done on the right, and an
 * undo back to the item as it was when the drawer opened. */
export function EditFoot({
  noun,
  changed,
  onUndo,
  onDelete,
  onDuplicate,
  onDone,
}: {
  noun: string;
  changed: boolean;
  onUndo: () => void;
  onDelete?: () => void;
  /** Phone only: the cards have no Duplicate button, so it sits here. */
  onDuplicate?: () => void;
  onDone: () => void;
}) {
  return (
    <div className="sheet-foot edit-foot">
      <p className="muted small">
        Changes apply as you type ·{" "}
        <button type="button" className="link" disabled={!changed} onClick={onUndo}>
          Undo changes to this {noun}
        </button>
      </p>
      <div className="drawer-foot">
        {onDelete && (
          <button type="button" className="danger-text" onClick={onDelete}>
            Delete {noun}
          </button>
        )}
        {onDuplicate && (
          <button type="button" className="secondary" onClick={onDuplicate}>
            Duplicate {noun}
          </button>
        )}
        <button type="button" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

/** A new item's drawer: the fields, then Cancel and the add button. Nothing is written until the
 * add button; Cancel, Esc and Close write nothing. */
export function AddDrawer({
  title,
  addText,
  canAdd,
  onCancel,
  onAdd,
  children,
}: {
  title: string;
  addText: string;
  canAdd: boolean;
  onCancel: () => void;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <Drawer title={title} onClose={onCancel}>
      {children}
      <div className="drawer-foot sheet-foot">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" disabled={!canAdd} onClick={onAdd}>
          {addText}
        </button>
      </div>
    </Drawer>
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
    <AddDrawer
      title={draft.title}
      addText={draft.addText}
      canAdd={item !== null}
      onCancel={() => onClose(null)}
      onAdd={() => onClose(item)}
    >
      {draft.render(value, onSet)}
    </AddDrawer>
  );
}
