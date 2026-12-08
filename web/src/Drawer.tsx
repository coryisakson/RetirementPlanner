import { useEffect, useId, useRef, type ReactNode } from "react";

/** A right-side panel for editing one list item. Not modal: no backdrop, so the header and the page
 * stay visible and the projection keeps updating as fields change. Focus moves into it when it
 * opens; Esc or the close button calls `onClose` (the opener puts focus back). It renders in place
 * (not in a portal) so edits still reach the form's change handler. */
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
  const headingId = useId();
  useEffect(() => {
    ref.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside
      ref={ref}
      className="drawer"
      role="dialog"
      aria-modal="false"
      aria-labelledby={headingId}
      tabIndex={-1}
    >
      <header className="drawer-head">
        <h3 id={headingId}>{title}</h3>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="drawer-body">{children}</div>
    </aside>
  );
}
