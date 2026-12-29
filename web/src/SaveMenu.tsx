import { useEffect, useRef, useState, type ReactNode } from "react";

/** The one save-state line (input-screens.md §16): what the server holds for these inputs. */
export function saveChip({
  dirty,
  writing,
  failed,
  retrying,
  viewing,
  latest,
}: {
  dirty: boolean;
  /** A draft write waits out its delay or is in flight. */
  writing: boolean;
  /** The last draft write failed. */
  failed: boolean;
  /** …and it is tried again on its own (not a refused value the person must fix). */
  retrying: boolean;
  viewing: number;
  latest: number;
}): { text: string; kind: "saved" | "kept" | "failed" } {
  if (failed)
    return {
      text: retrying
        ? "Couldn't keep your last change — retrying"
        : "Couldn't keep your last change — see the message below",
      kind: "failed",
    };
  if (dirty)
    return {
      text: writing ? "Keeping your changes…" : "Changes kept — not yet a version",
      kind: "kept",
    };
  if (viewing !== latest)
    return { text: `Viewing version ${viewing} · latest is ${latest}`, kind: "saved" };
  return { text: `All saved · version ${viewing}`, kind: "saved" };
}

/**
 * "Save as version N ▾": the Save button and the menu beside it (note, copy, undo, discard,
 * export). The menu is a disclosure of plain buttons; Escape or a click outside closes it.
 */
export default function SaveMenu({
  next,
  base,
  dirty,
  saving,
  note,
  onNote,
  suggestion,
  copy,
  onUndo,
  undoing,
  undoMessage,
  canDiscard,
  onDiscard,
  onExport,
}: {
  /** The number the next saved version gets. */
  next: number;
  /** The version the unsaved changes are based on. */
  base: number;
  dirty: boolean;
  saving: boolean;
  note: string;
  onNote: (note: string) => void;
  /** A note written from what changed, filled in when "Add a note…" opens an empty box. */
  suggestion: string;
  /** The "Make a copy" control (it opens its own name form inside the menu). */
  copy: ReactNode;
  onUndo: () => void;
  undoing: boolean;
  undoMessage: string | null;
  canDiscard: boolean;
  onDiscard: () => void;
  onExport: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [noting, setNoting] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const close = () => {
    setOpen(false);
    toggle.current?.focus();
  };
  const showNote = noting || note !== "";
  return (
    <div
      className="save-split"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="submit"
        className={dirty ? "save dirty" : "save"}
        disabled={!dirty || saving}
        title="Save these inputs as a new version (Ctrl/Cmd+S)"
      >
        {saving ? "Saving…" : `Save as version ${next}`}
      </button>
      <button
        type="button"
        ref={toggle}
        className="save-more secondary"
        aria-label="More save options"
        aria-expanded={open}
        aria-controls="save-menu"
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true">▾</span>
      </button>
      {showNote && (
        <label className="save-note">
          <span>Note for version {next}</span>
          <input
            value={note}
            maxLength={500}
            placeholder={suggestion || "What changed (optional)"}
            onChange={(e) => onNote(e.target.value)}
          />
        </label>
      )}
      <div id="save-menu" className="save-menu" hidden={!open}>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setNoting(true);
            if (note === "" && suggestion) onNote(suggestion);
            setOpen(false);
            // The box renders on this click; focus it once it is there.
            window.setTimeout(
              () => wrap.current?.querySelector<HTMLInputElement>(".save-note input")?.focus(),
              0,
            );
          }}
        >
          Add a note…
        </button>
        {copy}
        <button
          type="button"
          className="secondary"
          disabled={undoing}
          title="Undo the newest change to the unsaved inputs (Ctrl/Cmd+Z outside a box)"
          onClick={onUndo}
        >
          {undoing ? "Undoing…" : "Undo last change"}
        </button>
        {canDiscard && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setOpen(false);
              onDiscard();
            }}
          >
            Discard changes since version {base}…
          </button>
        )}
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setOpen(false);
            onExport();
          }}
        >
          Export a backup file
        </button>
      </div>
      {undoMessage && (
        <p className="muted small save-undo-note" role="status">
          {undoMessage}
        </p>
      )}
    </div>
  );
}
