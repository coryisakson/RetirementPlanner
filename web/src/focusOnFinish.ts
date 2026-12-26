import { useCallback, useEffect, useRef } from "react";

/** When a job the reader started finishes, brings its result heading into view and focuses it, so
 * a keyboard or screen-reader user lands on the result instead of hunting for it. It does nothing
 * if the reader has since left the tab (the panel is hidden) or moved focus to something else.
 *
 * Call `markStart()` when the job is requested; pass `finished` as true while its result shows;
 * attach `headingRef` to the result heading (which needs `tabIndex={-1}`). A result that was
 * already there without a start in this session (reopened) never takes focus. */
export function useFocusResultOnFinish(finished: boolean) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const started = useRef<{ focus: Element | null } | null>(null);
  const markStart = useCallback(() => {
    started.current = { focus: document.activeElement };
  }, []);
  useEffect(() => {
    if (!finished || !started.current) return;
    const { focus } = started.current;
    started.current = null;
    const heading = headingRef.current;
    if (!heading || heading.closest("[hidden]")) return;
    // Focus may rest on the Run button (disabled while the job runs) or on nothing; anywhere else
    // means the reader moved on.
    const now = document.activeElement;
    if (now && now !== document.body && now !== focus) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: "start" });
  }, [finished]);
  return { headingRef, markStart };
}
