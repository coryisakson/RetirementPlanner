export interface SourcedLeaf {
  path: string;
  value: unknown;
  source?: string | null;
  verified?: string | null;
  todo?: string | null;
  note?: string | null;
  estimate?: boolean;
  cross_check?: string | null;
  cross_check_url?: string | null;
}

/** Every sourced value in a profile (objects with `value` and `source` or `todo`). */
export function sourcedLeaves(node: unknown, path = ""): SourcedLeaf[] {
  if (Array.isArray(node)) return node.flatMap((x, i) => sourcedLeaves(x, `${path}[${i}]`));
  if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if ("value" in o && ("source" in o || "todo" in o))
      return [{ path, ...(o as Omit<SourcedLeaf, "path">) }];
    return Object.entries(o).flatMap(([k, v]) => sourcedLeaves(v, path ? `${path}.${k}` : k));
  }
  return [];
}

export function show(v: unknown): string {
  if (v === null || v === undefined) return "null";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}
