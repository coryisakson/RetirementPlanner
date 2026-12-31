/** localStorage that never throws: storage can be full, blocked or missing. A failed read is
 * null and a failed write is dropped, so the state still works for this page view. */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignored: see above.
  }
}
