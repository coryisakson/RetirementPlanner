import { useEffect, useState } from "react";

/** The phone breakpoint; keep in step with the `max-width: 640px` blocks in styles.css. */
export const PHONE_QUERY = "(max-width: 640px)";

/** Whether a media query matches now and as the window changes. False where `matchMedia` does
 * not exist (jsdom), so tests see the desktop layout unless they stub it. */
export function useMediaQuery(query: string): boolean {
  const read = () => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}
