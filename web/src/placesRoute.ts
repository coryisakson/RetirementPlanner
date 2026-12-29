/** Routes of the Places library (locations-ui.md §2.5, §2.7): `#/places`, `#/places?plan=3`
 * (opened from plan 3) and `#/places/<id>/edit` (the JSON editor; `new` builds one by hand). The
 * old `#/locations` link opens `#/places`. */
export interface PlacesRoute {
  plan: number | null;
  /** The place id the JSON editor has open ("new" for a blank place), or null for the list. */
  edit: string | null;
}

export function parsePlacesHash(hash: string): PlacesRoute | null {
  const m = /^#\/(?:places|locations)(?:\/([^/?]+)\/edit)?(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  const plan = new URLSearchParams(m[2] ?? "").get("plan");
  return {
    plan: plan && /^\d+$/.test(plan) ? Number(plan) : null,
    edit: m[1] ? decodeURIComponent(m[1]) : null,
  };
}

export function placesHref(route: Partial<PlacesRoute> = {}): string {
  const path = route.edit ? `#/places/${encodeURIComponent(route.edit)}/edit` : "#/places";
  return route.plan ? `${path}?plan=${route.plan}` : path;
}

/** The plan open in the page ("#/plans/3?in=…" -> 3), or null. */
export function openPlanId(hash = window.location.hash): number | null {
  const m = /^#\/plans\/(\d+)(?:\?.*)?$/.exec(hash);
  return m ? Number(m[1]) : null;
}

/** The library opened from the plan on screen, so its back link and "Use in my plan" know it. */
export function libraryHref(): string {
  return placesHref({ plan: openPlanId() });
}

/** The plan's Where you live tab, asked to add the library place `placeId` (it shows "added"). */
export function addToPlanHref(plan: number, placeId: string): string {
  return `#/plans/${plan}?in=locations&add_place=${encodeURIComponent(placeId)}`;
}

/** The `add_place` the tab was opened with, removed from the address so a reload does not add it
 * twice. */
export function takeAddPlace(): string | null {
  const [base, query = ""] = window.location.hash.split("?");
  const p = new URLSearchParams(query);
  const id = p.get("add_place");
  if (id === null) return null;
  p.delete("add_place");
  const rest = p.toString();
  window.history.replaceState(null, "", rest ? `${base}?${rest}` : base);
  return id;
}

// An editor with unsaved text asks before the page changes (App's router consults it).
let guard: (() => boolean) | null = null;

/** `ask` returns true to leave; null removes the guard. */
export function setLeaveGuard(ask: (() => boolean) | null) {
  guard = ask;
}

export function mayLeave(): boolean {
  return guard ? guard() : true;
}

// Compare's "Fill in N values" asks the place's card to open on its "To fill in". The card may not
// be mounted yet: it takes the request when it mounts.
let reveal: string | null = null;
export const REVEAL_PLACE = "rp-reveal-place";

export function revealPlace(id: string) {
  reveal = id;
  window.dispatchEvent(new Event(REVEAL_PLACE));
}

/** True once when the card of place `id` was asked to open. */
export function takeReveal(id: string): boolean {
  if (reveal !== id) return false;
  reveal = null;
  return true;
}
