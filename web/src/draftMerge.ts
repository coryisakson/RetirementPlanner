import { diffScenarios } from "./scenarioDiff";

/** One field edited both here (unsaved) and on the server (a chat edit or another tab). */
export interface DraftConflict {
  path: string;
  mine: unknown;
  theirs: unknown;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** `a.b[2].c` to ["a", "b", 2, "c"] (the path syntax of diffScenarios and the server's diff). */
function tokens(path: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    out.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  }
  return out;
}

/** Set (or, for undefined, remove) the value at `path`, creating missing parents. */
function setPath(root: unknown, path: string, value: unknown): void {
  const keys = tokens(path);
  let node = root as Record<string | number, unknown>;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (node[k] === undefined || node[k] === null)
      node[k] = typeof keys[i + 1] === "number" ? [] : {};
    node = node[k] as Record<string | number, unknown>;
  }
  const last = keys[keys.length - 1];
  if (value !== undefined) node[last] = clone(value);
  else if (Array.isArray(node)) {
    delete node[last as number];
    while (node.length > 0 && node[node.length - 1] === undefined) node.pop();
  } else delete node[last];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Three-way merge of an unsaved scenario onto a newer server draft.
 *
 * `base` is the last scenario the server and this editor agreed on, `mine` the editor's current
 * (unsaved) scenario, `theirs` the server's draft now. Fields only `mine` changed are reapplied on
 * top of `theirs`; a field both changed to different values is a conflict, and the merged scenario
 * keeps `theirs` for it until the user picks. Arrays are compared per index.
 */
export function mergeDraft(
  base: unknown,
  mine: unknown,
  theirs: unknown,
): { merged: unknown; conflicts: DraftConflict[] } {
  const merged = clone(theirs);
  const theirChanges = new Map(diffScenarios(base, theirs).map((c) => [c.path, c.b]));
  const conflicts: DraftConflict[] = [];
  for (const c of diffScenarios(base, mine)) {
    const t = theirChanges.get(c.path);
    if (theirChanges.has(c.path)) {
      if (!same(t, c.b)) conflicts.push({ path: c.path, mine: c.b, theirs: t });
      continue;
    }
    setPath(merged, c.path, c.b);
  }
  return { merged, conflicts };
}

/** Apply the user's choice to keep their own value for a conflicting field. */
export function keepMine<T>(scenario: T, conflict: DraftConflict): T {
  const next = clone(scenario);
  setPath(next, conflict.path, conflict.mine);
  return next;
}
