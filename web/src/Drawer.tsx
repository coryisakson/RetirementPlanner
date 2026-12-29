import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";

import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";

const FOCUSABLE =
  "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary";

/** A right-side panel for editing one list item. Not modal: no backdrop, so the header and the page
 * stay visible and the projection keeps updating as fields change. Focus moves to its first field
 * when it opens and Tab cycles inside it; Esc (with focus in the panel) or the close button calls
 * `onClose` (the opener puts focus back). It renders in place (not in a portal) so edits still
 * reach the form's change handler. */
export default function Drawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const phone = useMediaQuery(PHONE_QUERY);
  useEffect(() => {
    const first = body.current?.querySelector<HTMLElement>("input, select, textarea");
    (first ?? ref.current)?.focus();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const all = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (all.length === 0) return;
    const first = all[0];
    const last = all[all.length - 1];
    if (
      e.shiftKey &&
      (document.activeElement === first || document.activeElement === ref.current)
    ) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <aside
      ref={ref}
      className="drawer"
      role="dialog"
      aria-modal={phone ? "true" : "false"}
      aria-labelledby={headingId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="drawer-head">
        <h3 id={headingId}>{title}</h3>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="drawer-body" ref={body}>
        {children}
      </div>
    </aside>
  );
}
