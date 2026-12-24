import { useSyncExternalStore } from "react";

/** A headline number before and after a change (money as decimal strings, years as numbers). */
export interface DeltaValue {
  before: string | number | null;
  after: string | number | null;
}

export type DeltaKey =
  "net_to_heirs" | "ending_balance" | "lifetime_federal_tax" | "first_shortfall_year";

export type HeadlineDeltas = Partial<Record<DeltaKey, DeltaValue>>;

/** What the server said about a draft write (the `draft.changed` event). */
export interface DraftChanged {
  plan_id: number;
  rev: number;
  source: "ui" | "chat";
  summary: string;
  paths: string[];
  deltas: HeadlineDeltas | null;
  /** Set when the chat autosave setting also saved this edit as a version. */
  saved_version?: number;
}

// One notice at a time, outside React so the event stream can set it from anywhere.
let current: DraftChanged | null = null;
const listeners = new Set<() => void>();

export function setChatNotice(n: DraftChanged | null): void {
  current = n;
  listeners.forEach((l) => l());
}

export function useChatNotice(): DraftChanged | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
