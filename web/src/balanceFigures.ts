import { money } from "./format";

export interface BalanceFigure {
  /** Stable key of the metric. */
  key: "net_to_heirs" | "after_tax_ending" | "ending";
  label: string;
  /** Short name used inside another tile's "(= ...)" note. */
  short: string;
  value: string | null | undefined;
}

export interface ShownBalance {
  key: BalanceFigure["key"];
  label: string;
  /** The formatted dollars. */
  text: string;
}

/**
 * The balance figures worth a tile of their own. The same equality rule as the Overview header:
 * two figures are equal when they format to the same whole dollars. A figure equal to an earlier
 * one is not shown again; the earlier tile says so ("Net to heirs (= ending balance)"). An absent
 * figure is never shown.
 */
export function distinctBalances(figures: BalanceFigure[]): ShownBalance[] {
  const shown: ShownBalance[] = [];
  const same = new Map<string, string[]>();
  for (const f of figures) {
    if (f.value == null) continue;
    const text = money(Number(f.value));
    const first = shown.find((s) => s.text === text);
    if (first) same.set(first.key, [...(same.get(first.key) ?? []), f.short]);
    else shown.push({ key: f.key, label: f.label, text });
  }
  return shown.map((s) => {
    const eq = same.get(s.key);
    return eq ? { ...s, label: `${s.label} (= ${eq.join(" and ")})` } : s;
  });
}
