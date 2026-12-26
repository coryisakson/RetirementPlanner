import { createContext, useSyncExternalStore } from "react";

/** Given by a `Field` to the number box inside it, so the field shows the box's error in its own
 * error line (and outlines itself). */
export const FieldProblemContext = createContext<{
  errId: string;
  report: (message: string) => void;
} | null>(null);

/** A number box whose text is blank (and required), unparsable or out of range. While any exists,
 * saving and running are blocked and the results are marked as not reflecting it. */
export interface NumberError {
  id: string;
  label: string;
  message: string;
  el: HTMLElement;
}

let list: NumberError[] = [];
const listeners = new Set<() => void>();

/** Records (or, with `null`, clears) the error of one box. */
export function setNumberError(id: string, error: Omit<NumberError, "id"> | null) {
  const at = list.findIndex((e) => e.id === id);
  if (error === null) {
    if (at < 0) return;
    list = list.filter((e) => e.id !== id);
  } else if (at < 0) {
    list = [...list, { id, ...error }];
  } else {
    const old = list[at];
    if (old.label === error.label && old.message === error.message && old.el === error.el) return;
    list = list.map((e, i) => (i === at ? { id, ...error } : e));
  }
  listeners.forEach((l) => l());
}

export function useNumberErrors(): NumberError[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => list,
  );
}

/** "Retirement age is required" or "Life expectancy: Must be at least 50." */
export function errorText(e: NumberError): string {
  return e.message.startsWith(e.label) ? e.message : `${e.label}: ${e.message}`;
}

/** The fields to fix, named, for a blocked button's message. */
export function blockedMessage(errors: NumberError[]): string {
  return `Fix first: ${errors.map(errorText).join("; ")}`;
}
