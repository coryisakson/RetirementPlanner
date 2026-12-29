import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  inspectLocation,
  type LocationEntry,
  type LocationProfile,
  type Scenario,
  type SourcedValue,
} from "./api";
import { Field } from "./FormFields";
import NumberInput from "./NumberInput";
import { placeTitle, valueLabel } from "./placeLabels";
import { libraryHref, REVEAL_PLACE, takeReveal } from "./placesRoute";
import { homeMultiplier, ProfileFacts } from "./ProfileFacts";
import { Collapsible } from "./Tabs";
import { placeIdAt, sortedEntries, yearsText } from "./WhereYouLive";

type Key = string | number;
type Item = LocationEntry["unverified"][number];

/** "inheritance.exemptions[0].exemption" -> ["inheritance", "exemptions", 0, "exemption"]. */
export function pathKeys(path: string): Key[] {
  return path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean)
    .map((k) => (/^\d+$/.test(k) ? Number(k) : k));
}

function getAt(node: unknown, keys: Key[]): unknown {
  let at = node;
  for (const k of keys) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<Key, unknown>)[k];
  }
  return at;
}

/** A copy of `node` with `value` at `keys`; arrays and objects on the way are copied. */
function setAt<T>(node: T, keys: Key[], value: unknown): T {
  if (!keys.length) return value as T;
  const [k, ...rest] = keys;
  const child = getAt(node, [k]);
  if (Array.isArray(node)) {
    const out = [...node];
    out[k as number] = setAt(child, rest, value);
    return out as T;
  }
  return { ...(node as object), [k]: setAt(child, rest, value) } as T;
}

const isLeaf = (x: unknown): x is SourcedValue<unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x) && "value" in x;

/** Every sourced value under `node`, by its path ("local_tax.surcharges[0].rate"). */
function leaves(node: unknown, prefix = "", out = new Map<string, SourcedValue<unknown>>()) {
  if (isLeaf(node)) out.set(prefix, node);
  else if (Array.isArray(node)) node.forEach((x, i) => leaves(x, `${prefix}[${i}]`, out));
  else if (node !== null && typeof node === "object")
    for (const [k, x] of Object.entries(node)) leaves(x, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

/** Numbers sent as text compare by value ("1.60" equals "1.6"). */
function norm(v: unknown): unknown {
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === "object")
    // Saved plans store keys sorted; the library keeps the file's order. Order is not a change.
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
    );
  return v;
}
const same = (a: unknown, b: unknown) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

export interface LibraryChange {
  path: string;
  label: string;
  old: unknown;
  new: unknown;
  leaf: SourcedValue<unknown>;
}

/** Sourced values in the library entry that differ from the plan's copy (locations-ui.md §2.4).
 * Only values the library has a source for count; a value missing from the copy counts only when
 * the copy has the place it would go. */
export function libraryChanges(copy: LocationProfile, lib: LocationProfile): LibraryChange[] {
  const out: LibraryChange[] = [];
  for (const [path, leaf] of leaves(lib)) {
    if (leaf.value === null || leaf.value === undefined || !leaf.source) continue;
    const keys = pathKeys(path);
    const parent = getAt(copy, keys.slice(0, -1));
    if (parent === null || typeof parent !== "object") continue;
    const mine = getAt(copy, keys);
    const old = isLeaf(mine) ? mine.value : undefined;
    if (isLeaf(mine) && same(old, leaf.value)) continue;
    out.push({ path, label: valueLabel(path), old, new: leaf.value, leaf });
  }
  return out;
}

/** The copy with the library's leaves for `changes` (every other value stays the plan's). */
export function applyChanges(copy: LocationProfile, changes: LibraryChange[]): LocationProfile {
  return changes.reduce((p, c) => setAt(p, pathKeys(c.path), c.leaf), copy);
}

function shown(v: unknown): string {
  if (v === null || v === undefined) return "empty";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "object") return "a table of values";
  return String(v);
}

const today = () => new Date().toISOString().slice(0, 10);

/** A value the user typed: sourced as "Provided by you" (CLAUDE.md: tax law stays data with a
 * provenance), so the schema accepts it and the library's check shows it as the user's. */
export function provided<T>(leaf: SourcedValue<T> | undefined, value: T): SourcedValue<T> {
  const d = today();
  return { ...leaf, value, source: `Provided by you, ${d}`, verified: d, todo: null };
}

/** What uses a place in the plan: "now (2026 – 2034)", "the 2035 move (2035 onward)", the home,
 * a property, the domicile, a withdrawal policy. A place in use cannot be removed. */
export function placeUses(scenario: Scenario, id: string): string[] {
  // From the saved entries, not the plan's years: a move after the plan's end still needs it.
  const start = scenario.start_year;
  const entries = sortedEntries(scenario).map((e) => e.seg);
  const later = entries.filter((s) => s.start_year > start);
  const out: string[] = [];
  if (placeIdAt(scenario, start) === id)
    out.push(
      `now (${yearsText({ key: id, from: start, to: later[0] && later[0].start_year - 1 })})`,
    );
  later.forEach((s, i) => {
    if (s.location_id !== id) return;
    const to = later[i + 1] && later[i + 1].start_year - 1;
    out.push(`the ${s.start_year} move (${yearsText({ key: id, from: s.start_year, to })})`);
  });
  if (scenario.location?.id === id && !out.some((u) => u.startsWith("now")))
    out.push("the plan's starting place");
  if (scenario.home?.location_id === id) out.push("the home");
  for (const p of scenario.properties ?? [])
    if (p.location_id === id) out.push(p.label ? `the property "${p.label}"` : "a property");
  if (scenario.domicile_state_id === id) out.push("the state that still taxes you");
  const policies = (scenario.strategy as { withdrawal_by_location?: Record<string, unknown> })
    ?.withdrawal_by_location;
  if (policies && id in policies) out.push("a withdrawal policy");
  return out;
}

const AREAS: [string, string, (p: LocationProfile) => boolean][] = [
  ["local_tax", "income tax", (p) => !!p.local_tax],
  ["health", "health", (p) => !!p.health && p.health.kind !== "none"],
  [
    "asset_taxes",
    "property tax",
    (p) => {
      const at = (p.asset_taxes ?? {}) as Record<string, unknown>;
      return !!(at.home_property_rate || at.home_multiplier);
    },
  ],
  ["inheritance", "inheritance", (p) => !!p.inheritance],
];

/** "income tax ✓ · health ✓ · property tax ⚠": what the place adds, ⚠ where a value is missing. */
export function coversText(p: LocationProfile, missing: string[]): string {
  const parts = AREAS.filter(([, , has]) => has(p)).map(([key, word]) => {
    const gap = missing.some((m) => m === key || m.startsWith(`${key}.`));
    return `${word} ${gap ? "⚠" : "✓"}`;
  });
  return parts.length ? parts.join(" · ") : "US federal tax only";
}

/** Living costs as a percent of your spending ("120"), from the stored multiplier ("1.2"). */
const toPct = (m: string | undefined) => String(Number((Number(m ?? "1") * 100).toFixed(2)));

const keepKey = (id: string) => `placeUpdate.keep.${id}`;
const signature = (changes: LibraryChange[]) =>
  JSON.stringify(changes.map((c) => [c.path, norm(c.new)]));

function readKept(id: string): string | null {
  try {
    return localStorage.getItem(keepKey(id));
  } catch {
    return null;
  }
}

/** One empty value: the box its kind needs, labelled in words, with the source's note. */
function FillIn({
  profile,
  item,
  onChange,
}: {
  profile: LocationProfile;
  item: Item;
  onChange: (p: LocationProfile) => void;
}) {
  const keys = pathKeys(item.path);
  const leaf = getAt(profile, keys) as SourcedValue<unknown> | undefined;
  const value = leaf?.value;
  const name = profile.name || profile.id;
  const aria = `${name}: ${item.label}`;
  const set = (v: unknown) => onChange(setAt(profile, keys, provided(leaf, v)));
  const hint = item.todo.replace(/^TODO\(verify\)\s*/, "");
  const kind = item.kind ?? "other";
  let box;
  if (kind === "other")
    box = (
      <p className="muted small">
        A table of values: fill it in on your copy in the <a href={libraryHref()}>Places library</a>
        , then add that copy to this plan.
      </p>
    );
  else if (kind === "yes_no")
    box = (
      <select
        aria-label={aria}
        value={value === true ? "yes" : value === false ? "no" : ""}
        onChange={(e) => e.target.value && set(e.target.value === "yes")}
      >
        <option value="">Choose…</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    );
  else if (kind === "rate")
    box = (
      <NumberInput
        min={0}
        max={100}
        step={0.01}
        strict
        aria-label={`${aria} (%)`}
        value={value === null || value === undefined ? "" : toPct(String(value))}
        onValue={(pct) => set(String(Number((pct / 100).toFixed(6))))}
      />
    );
  else
    box = (
      <NumberInput
        min={0}
        step={kind === "whole" ? 1 : 0.01}
        strict
        aria-label={kind === "amount" ? `${aria} (${profile.currency ?? "USD"})` : aria}
        value={value === null || value === undefined ? "" : String(value)}
        onValue={(n, text) => set(kind === "whole" ? Math.round(n) : text)}
      />
    );
  return (
    <div className="fill-in">
      <Field label={item.label} help="location.fill_in">
        {box}
      </Field>
      {hint && <p className="muted small">{hint}</p>}
    </div>
  );
}

/** A place in the plan (locations-ui.md §2.4): "Ready ✓" or "N to fill in", what it covers and
 * what uses it; then what to fill in, the household's facts here, library updates and Remove. */
export default function PlaceCard({
  scenario,
  profile: p,
  library,
  fxShown,
  fx,
  onFx,
  onChange,
  onRemove,
}: {
  scenario: Scenario;
  profile: LocationProfile;
  /** The library entry with the same id, if any. */
  library: LocationEntry | undefined;
  /** Show the exchange-rate box on this card (it is empty, or being typed in). */
  fxShown: boolean;
  fx: string | undefined;
  onFx: (text: string) => void;
  onChange: (p: LocationProfile) => void;
  onRemove: () => void;
}) {
  const check = useQuery({
    queryKey: ["place-check", p],
    queryFn: () => inspectLocation(p),
    placeholderData: keepPreviousData,
  });
  // A value filled in here stays on screen while it is typed (the check then no longer lists it).
  const [touched, setTouched] = useState<Item[]>([]);
  const nulls = check.data?.unverified ?? [];
  const fill = [...nulls, ...touched.filter((t) => !nulls.some((u) => u.path === t.path))];
  const onFill = (item: Item) => (next: LocationProfile) => {
    if (!touched.some((t) => t.path === item.path)) setTouched([...touched, item]);
    onChange(next);
  };

  const fxMissing = !!p.currency && p.currency !== "USD" && !String(fx ?? "").trim();
  const at = (p.asset_taxes ?? {}) as Record<string, unknown>;
  const ownedHere =
    scenario.home?.location_id === p.id ||
    (scenario.properties ?? []).some((x) => x.location_id === p.id);
  const baseMissing = !!homeMultiplier(p) && ownedHere && !String(at.home_base_amount ?? "");
  // Like the rate, the property-tax base stays at the top once it was asked for there.
  const [baseTop, setBaseTop] = useState(false);
  if (baseMissing && !baseTop) setBaseTop(true);

  const count = nulls.length + (fxMissing ? 1 : 0) + (baseMissing ? 1 : 0);
  const status = check.isError
    ? "Values not checked"
    : !check.data
      ? "Checking…"
      : count
        ? `${count} to fill in`
        : "Ready ✓";
  const missing = [...nulls.map((u) => u.path), ...(baseMissing ? ["asset_taxes.base"] : [])];
  const uses = placeUses(scenario, p.id);
  const living = toPct(p.living_cost?.multiplier);
  const feie = (scenario.location_timeline ?? []).some(
    (s) => s.location_id === p.id && Object.values(s.feie ?? {}).some((c) => c?.claim_feie),
  );
  const summary = [
    status,
    `Covers: ${coversText(p, missing)}`,
    `Used by: ${uses.length ? uses.join(", ") : "nothing yet"}`,
    ...(living !== "100" ? [`Living costs ${living}%`] : []),
    ...(feie ? ["FEIE on"] : []),
  ].join(" · ");

  const changes = library ? libraryChanges(p, library.profile) : [];
  const sig = signature(changes);
  const [kept, setKept] = useState(() => readKept(p.id));
  const [review, setReview] = useState(false);
  const update = changes.length > 0 && kept !== sig;
  const keepMine = () => {
    try {
      localStorage.setItem(keepKey(p.id), sig);
    } catch {
      // Storage blocked: the banner hides for this visit only.
    }
    setKept(sig);
    setReview(false);
  };

  // Compare's "Fill in N values" opens this card and puts the focus on what to fill in.
  const [reveal, setReveal] = useState(0);
  const fillRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const take = () => {
      if (takeReveal(p.id)) setReveal((n) => n + 1);
    };
    take();
    window.addEventListener(REVEAL_PLACE, take);
    return () => window.removeEventListener(REVEAL_PLACE, take);
  }, [p.id]);
  useEffect(() => {
    if (!reveal) return;
    // Once the card has opened and the tab is shown.
    const t = setTimeout(() => {
      const el = fillRef.current;
      el?.scrollIntoView?.({ block: "center" });
      el?.querySelector<HTMLElement>("input, select")?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [reveal]);

  const regime = p.special_regime;
  const ticked = regime ? regime.checklist.filter((c) => c.ticked).length : 0;
  const title = placeTitle(p);

  return (
    <Collapsible id={`location.${p.id}`} title={title} summary={summary} reveal={reveal}>
      <p className="muted small place-status" data-testid={`place-status-${p.id}`}>
        {summary}
      </p>
      {(fill.length > 0 || fxShown || baseTop) && (
        <div className="to-fill-in" ref={fillRef}>
          <h4>To fill in</h4>
          {fill.map((u) => (
            <FillIn key={u.path} profile={p} item={u} onChange={onFill(u)} />
          ))}
          {p.currency && fxShown && (
            <div className="needed-field">
              <Field label={`Needed: 1 ${p.currency} = $`} help="assumptions.fx">
                <NumberInput
                  step={0.0001}
                  aria-label={`US dollars per ${p.currency}`}
                  value={fx}
                  onValue={(_, text) => onFx(text)}
                />
              </Field>
            </div>
          )}
          {baseTop && <ProfileFacts profile={p} onChange={onChange} part="base" />}
        </div>
      )}
      <h4>About your household here</h4>
      <ProfileFacts profile={p} onChange={onChange} part={baseTop ? "care" : undefined} />
      <Field label="Living costs here vs your spending (%)" help="location.living_cost_multiplier">
        <NumberInput
          step={5}
          min={10}
          max={1000}
          strict
          aria-label={`${p.name || p.id}: living costs here vs your spending (%)`}
          value={living}
          onValue={(pct) =>
            onChange({
              ...p,
              living_cost: {
                extra_annual: "0",
                ...p.living_cost,
                multiplier: String(Number((pct / 100).toFixed(4))),
              },
            })
          }
        />
      </Field>
      {regime && (
        <details className="regime-checklist">
          <summary>
            {regime.name}: {ticked} of {regime.checklist.length} conditions ticked
          </summary>
          {regime.checklist.map((c, i) => (
            <label key={c.key} className="check">
              <input
                type="checkbox"
                checked={c.ticked}
                onChange={(e) =>
                  onChange({
                    ...p,
                    special_regime: {
                      ...regime,
                      checklist: regime.checklist.map((x, j) =>
                        j === i ? { ...x, ticked: e.target.checked } : x,
                      ),
                    },
                  })
                }
              />
              {c.label}
            </label>
          ))}
          <p className="muted">
            The regime applies only when every item is ticked; then for{" "}
            {regime.duration_years.value ?? "?"} years from the move, after which the normal
            settings apply.
          </p>
        </details>
      )}
      {update && (
        <div className="library-update" role="region" aria-label={`Library update for ${title}`}>
          <p>
            The library has newer values ({changes.length} changed).{" "}
            {!review && (
              <button type="button" className="link" onClick={() => setReview(true)}>
                Review update
              </button>
            )}
          </p>
          {review && (
            <>
              <ul>
                {changes.map((c) => (
                  <li key={c.path}>
                    {c.label}: {shown(c.old)} → {shown(c.new)}
                  </li>
                ))}
              </ul>
              <p className="muted small">
                Apply changes this plan&apos;s results. Your own entries elsewhere on this card
                stay.
              </p>
              <div className="row-actions">
                <button
                  type="button"
                  onClick={() => {
                    setReview(false);
                    onChange(applyChanges(p, changes));
                  }}
                >
                  Apply
                </button>
                <button type="button" className="secondary" onClick={keepMine}>
                  Keep mine
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="row-actions place-remove">
        <button type="button" className="secondary" disabled={uses.length > 0} onClick={onRemove}>
          Remove from this plan
        </button>
        {uses.length > 0 && (
          <span className="muted small">In use: {uses.join(", ")}. Change those first.</span>
        )}
      </div>
    </Collapsible>
  );
}
