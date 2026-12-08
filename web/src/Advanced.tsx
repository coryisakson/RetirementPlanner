import type { ReactNode } from "react";
import { useStoredFlag } from "./Tabs";

/** Rarely edited fields, folded away. Collapsed by default and remembered per `id` in the browser.
 * The content stays mounted while collapsed, so the form still validates and counts these fields;
 * a rejected field shows "needs attention" on the summary (see `.advanced:has(:invalid)`). */
export default function Advanced({
  id,
  title = "Advanced",
  children,
}: {
  id: string;
  title?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useStoredFlag(`advanced.${id}`, false);
  return (
    <details
      className="advanced"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>{title}</summary>
      {children}
    </details>
  );
}
