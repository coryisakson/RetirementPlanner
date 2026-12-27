import type { ReactNode } from "react";

/** The sentence that opens a results page and answers its question (UX review P1). `live` marks
 * answers that change when a job on the page finishes, so screen readers hear the new one. */
export default function PageAnswer({
  children,
  live = false,
  testId,
}: {
  children: ReactNode;
  live?: boolean;
  testId?: string;
}) {
  return (
    <p className="page-answer" role={live ? "status" : undefined} data-testid={testId}>
      {children}
    </p>
  );
}
