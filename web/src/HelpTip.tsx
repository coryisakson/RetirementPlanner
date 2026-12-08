import { useId, useState, type KeyboardEvent } from "react";
import { HELP, sourceUrl } from "./help";

/** A "?" button next to a field label. The popover opens on hover, focus, click or Enter and
 * closes on Esc, blur or when the pointer leaves. It sits beside the label, not inside it, so the
 * field's accessible name is unchanged. */
export default function HelpTip({ id, label }: { id: string; label: string }) {
  const entry = HELP[id];
  const popId = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  if (!entry) return null;
  const open = (hover || focus) && !dismissed;
  const url = sourceUrl(entry.sourceKey);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    // Close the tip only: an open drawer listens for Esc too.
    e.stopPropagation();
    setDismissed(true);
  };
  return (
    <span
      className="helptip"
      onMouseEnter={() => {
        setHover(true);
        setDismissed(false);
      }}
      onMouseLeave={() => setHover(false)}
      onFocus={() => {
        setFocus(true);
        setDismissed(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocus(false);
      }}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="helptip-btn"
        aria-expanded={open}
        aria-describedby={open ? popId : undefined}
        onClick={() => setDismissed(false)}
      >
        {/* The name is text, not an aria-label: label queries for the field itself must not also
            find this button. */}
        <span aria-hidden="true">?</span>
        <span className="visually-hidden">Help: {label}</span>
      </button>
      {open && (
        <span id={popId} role="note" className="helptip-pop">
          <span className="helptip-short">{entry.short}</span>{" "}
          {entry.long && <span className="helptip-long">{entry.long}</span>}
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer">
              Source
            </a>
          )}
        </span>
      )}
    </span>
  );
}
