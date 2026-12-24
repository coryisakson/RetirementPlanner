/** Briefly highlight the form fields whose value changed under the user (a chat edit). Fields have
 * no path of their own, so the form is compared by what the user sees: panel, label, nth field. */

export const CHANGED_CLASS = "chat-changed";
const FIELDS = "input, select, textarea";

function labelOf(el: Element): string {
  const own = el.getAttribute("aria-label");
  if (own) return own;
  const label = el.closest("label");
  return label?.querySelector("span")?.textContent ?? label?.textContent ?? el.id ?? "";
}

function valueOf(el: Element): string {
  const input = el as HTMLInputElement;
  return input.type === "checkbox" || input.type === "radio"
    ? String(input.checked)
    : String(input.value);
}

/** Visit every field with its key: `panel|label|n`, n counting fields that share a label (rows). */
function eachField(root: ParentNode, fn: (el: Element, key: string) => void): void {
  const seen = new Map<string, number>();
  root.querySelectorAll(FIELDS).forEach((el) => {
    const base = `${el.closest("[role=tabpanel]")?.id ?? ""}|${labelOf(el)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    fn(el, `${base}|${n}`);
  });
}

export function snapshotFields(root: ParentNode): Map<string, string> {
  const out = new Map<string, string>();
  eachField(root, (el, key) => out.set(key, valueOf(el)));
  return out;
}

/** Mark every field that is new or differs from `before`; the mark is removed after `ms`. Returns
 * how many fields were marked. */
export function markChanged(root: ParentNode, before: Map<string, string>, ms = 6000): number {
  const marked: Element[] = [];
  eachField(root, (el, key) => {
    if (before.get(key) !== valueOf(el)) marked.push(el.closest("label") ?? el);
  });
  marked.forEach((el) => el.classList.add(CHANGED_CLASS));
  if (marked.length > 0) {
    setTimeout(() => marked.forEach((el) => el.classList.remove(CHANGED_CLASS)), ms);
  }
  return marked.length;
}
