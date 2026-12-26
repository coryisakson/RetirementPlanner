import { useState, type ReactNode } from "react";
import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";

/** A disclosure that exists only on phones. Wider screens (and tests without `matchMedia`) show
 * the content open with no summary, so the desktop layout is unchanged. On a phone it starts
 * closed and the reader's choice sticks. */
export default function PhoneFold({
  summary,
  className,
  children,
}: {
  summary: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [opened, setOpened] = useState(false);
  return (
    <details
      className={className ? `phone-fold ${className}` : "phone-fold"}
      open={!phone || opened}
      onToggle={(e) => phone && setOpened(e.currentTarget.open)}
    >
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
