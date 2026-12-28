import type { ReactNode } from "react";

/** The Compare tab's modes (UX P-S8), in the review's order: one picker, "Compare this plan with
 * …". Each mode's part has the id `compare-<id>`, so an old tab id (locations) can open its mode. */
export const COMPARE_MODES = [
  { id: "pinned", label: "A pinned version" },
  { id: "strategy", label: "A strategy preset" },
  { id: "aca", label: "An ACA income limit" },
  { id: "places", label: "A location timeline" },
  { id: "other", label: "Another plan or version" },
] as const;
export type CompareMode = (typeof COMPARE_MODES)[number]["id"];

export const COMPARE_PART = "compare-";

/** The mode a section id opens ("compare-places" → "places"), or null for any other section. */
export function compareModeOf(section: string | null): CompareMode | null {
  if (!section?.startsWith(COMPARE_PART)) return null;
  const id = section.slice(COMPARE_PART.length);
  return COMPARE_MODES.find((m) => m.id === id)?.id ?? null;
}

/** The first mode that compares two different things: the pins once there are two of them, else a
 * strategy preset (which itself starts on a preset that differs from the current strategy). */
export function defaultCompareMode(pins: number): CompareMode {
  return pins >= 2 ? "pinned" : "strategy";
}

/** The picker and every mode's part. The parts not chosen stay mounted but hidden, so a run in one
 * mode is still there after looking at another. */
export default function CompareModes({
  mode,
  onMode,
  parts,
}: {
  mode: CompareMode;
  onMode: (m: CompareMode) => void;
  parts: Record<CompareMode, ReactNode>;
}) {
  return (
    <>
      <div className="actions">
        <label className="field inline">
          <span>Compare this plan with</span>
          <select value={mode} onChange={(e) => onMode(e.target.value as CompareMode)}>
            {COMPARE_MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {COMPARE_MODES.map((m) => (
        <div key={m.id} id={`${COMPARE_PART}${m.id}`} hidden={m.id !== mode}>
          {parts[m.id]}
        </div>
      ))}
    </>
  );
}
