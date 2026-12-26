import { useEffect } from "react";

const SELECTOR = ".table-wrap";
const FALLBACK = "Scrollable table";

/** What a keyboard or screen-reader user hears for a scrolling table wrapper: the table's own
 * label or caption, else a generic name. */
function regionName(wrap: HTMLElement): string {
  const table = wrap.querySelector("table");
  const label = table?.getAttribute("aria-label")?.trim();
  if (label) return label;
  const caption = table?.querySelector("caption")?.textContent?.trim();
  return caption || FALLBACK;
}

/** A wrapper that scrolls sideways must be reachable by keyboard (axe: scrollable-region-focusable).
 * Adds tabindex, role and a name only while the content overflows, so tables that fit add no tab
 * stops. */
export function syncScrollRegion(wrap: HTMLElement): void {
  if (wrap.scrollWidth > wrap.clientWidth) {
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", regionName(wrap));
  } else {
    wrap.removeAttribute("tabindex");
    wrap.removeAttribute("role");
    wrap.removeAttribute("aria-label");
  }
}

/** Keeps every `.table-wrap` in the document in sync, as tables mount and as widths change. */
export function useScrollRegions(): void {
  useEffect(() => {
    // Observed element (the wrapper or its table) -> the wrapper to re-check.
    const owner = new WeakMap<Element, HTMLElement>();
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            for (const e of entries) {
              const wrap = owner.get(e.target);
              if (wrap) syncScrollRegion(wrap);
            }
          });
    const scan = () => {
      for (const wrap of document.querySelectorAll<HTMLElement>(SELECTOR)) {
        if (owner.has(wrap)) continue;
        owner.set(wrap, wrap);
        resize?.observe(wrap);
        const table = wrap.querySelector("table");
        if (table) {
          owner.set(table, wrap);
          resize?.observe(table);
        }
        syncScrollRegion(wrap);
      }
    };
    scan();
    const mutations = new MutationObserver(scan);
    mutations.observe(document.body, { childList: true, subtree: true });
    return () => {
      mutations.disconnect();
      resize?.disconnect();
    };
  }, []);
}
