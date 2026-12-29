import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  createLocation,
  deleteLocation,
  getPlan,
  listLocations,
  updateLocation,
  type LocationEntry,
  type LocationProfile,
} from "./api";
import AddPlacePanel from "./AddPlacePanel";
import Drawer from "./Drawer";
import { coversText } from "./PlaceCard";
import { placeTitle, valueLabel } from "./placeLabels";
import { addToPlanHref, placesHref, setLeaveGuard, type PlacesRoute } from "./placesRoute";
import { homeMultiplier, ProfileFacts } from "./ProfileFacts";
import { cell, colHead, row, rowgroup, stackTable } from "./stackTable";

interface SourcedLeaf {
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

/** A value the user supplied ("Provided by …") rather than one read from an official page. */
export function isUserProvided(l: { source?: string | null }): boolean {
  return Boolean(l.source && !l.source.startsWith("https://"));
}

/** Same prefix as the server's `location_prompt.AI_SOURCE_PREFIX`. */
const FROM_AI = "Provided by AI chat (unverified)";

function Provenance({ l }: { l: SourcedLeaf }) {
  if (l.value === null) return <span className="badge warn">{l.todo}</span>;
  const user = isUserProvided(l);
  return (
    <>
      {user ? (
        <span className="badge">user-provided</span>
      ) : (
        <a href={l.source ?? undefined} target="_blank" rel="noreferrer noopener">
          source
        </a>
      )}{" "}
      {l.estimate && <span className="badge">estimate (editable)</span>}{" "}
      {l.todo && <span className="badge warn">{l.todo}</span>}{" "}
      {user ? l.source : `verified ${l.verified ?? ""}`}
      {l.note && <div className="muted">{l.note}</div>}
      {l.cross_check && (
        <div className="muted">
          Cross-check: {l.cross_check}{" "}
          {l.cross_check_url && (
            <a href={l.cross_check_url} target="_blank" rel="noreferrer noopener">
              official page
            </a>
          )}
        </div>
      )}
    </>
  );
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

/** Label / value / source rows; on a phone each row is a card (no table scrolls sideways). */
function Sources({ profile }: { profile: LocationProfile }) {
  const leaves = sourcedLeaves(profile);
  return (
    <table className="mini stack-table place-sources" {...stackTable}>
      <thead {...rowgroup}>
        <tr {...row}>
          <th {...colHead}>Value</th>
          <th {...colHead}>Setting</th>
          <th {...colHead}>Source / status</th>
        </tr>
      </thead>
      <tbody {...rowgroup}>
        {leaves.map((l) => (
          <tr key={l.path} {...row} className={l.value === null ? "warn" : undefined}>
            <td {...cell("Value")}>{valueLabel(l.path)}</td>
            <td {...cell("Setting")} className="clip">
              {show(l.value).slice(0, 120)}
            </td>
            <td {...cell("Source")}>
              <Provenance l={l} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** `base`, else `base-2`, `base-3`… : the first id no place has. */
export function freeId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** "My copy" of a place: a free id (`-copy`, `-copy-2`, …) and a matching name. */
export function copyOf(p: LocationProfile, taken: Iterable<string>): LocationProfile {
  const id = freeId(`${p.id}-copy`, taken);
  const n = id.slice(`${p.id}-copy`.length).replace(/^-/, "");
  return { ...p, id, name: `${p.name || p.id} (copy${n ? ` ${n}` : ""})` };
}

const messbetragMissing = (p: LocationProfile) =>
  !!homeMultiplier(p) && !(p.asset_taxes as Record<string, unknown> | undefined)?.home_base_amount;

/** "Ready ✓", or "1 to fill in · 9 to check": empty values (and the household's property-tax
 * base), then values to check (disputed, or drafted by an AI chat). */
export function libraryStatus(e: LocationEntry): string {
  const fill = e.unverified.length + (messbetragMissing(e.profile) ? 1 : 0);
  const check =
    (e.disputed ?? []).length +
    sourcedLeaves(e.profile).filter((l) => l.value !== null && (l.source ?? "").startsWith(FROM_AI))
      .length;
  const parts = [...(fill ? [`${fill} to fill in`] : []), ...(check ? [`${check} to check`] : [])];
  return parts.length ? parts.join(" · ") : "Ready ✓";
}

/** A disputed value in words: what the planner uses and what the official source says. */
function disputedText(p: LocationProfile, d: { path: string; todo: string; kind?: string }) {
  const leaf = sourcedLeaves(p).find((l) => l.path === d.path);
  const v = leaf?.value;
  const num = typeof v === "string" || typeof v === "number" ? Number(v) : NaN;
  const shown =
    d.kind === "rate" && !Number.isNaN(num)
      ? `${Number((num * 100).toFixed(4))}%`
      : show(v).slice(0, 40);
  const whose = leaf && (isUserProvided(leaf) || leaf.estimate) ? "your estimate " : "";
  const note = d.todo.replace(/^TODO\(verify\)\s*/, "");
  const uses = leaf && v !== null ? `Uses ${whose}${shown}. ` : "";
  return { text: `${uses}${note}`, url: leaf?.cross_check_url ?? null };
}

/** One place in the library: what it covers, its counts, then the actions (one blue at most). */
function LibraryCard({
  entry: e,
  plan,
  taken,
  onDeleted,
}: {
  entry: LocationEntry;
  plan: number | null;
  taken: string[];
  onDeleted: (text: string) => void;
}) {
  const client = useQueryClient();
  const p = e.profile;
  const title = placeTitle(p);
  const menu = useRef<HTMLDetailsElement>(null);
  const copy = useMutation({
    mutationFn: () => createLocation(copyOf(p, taken)),
    onSuccess: (made) => {
      void client.invalidateQueries({ queryKey: ["locations"] });
      window.location.hash = placesHref({ plan, edit: made.profile.id });
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteLocation(p.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["locations"] });
      onDeleted(`${title} deleted. Plans that used it keep their own copy.`);
    },
  });
  const missing = e.unverified.map((u) => u.path);
  const fromAi = sourcedLeaves(p).some((l) => (l.source ?? "").startsWith(FROM_AI));
  const labels = Array.from(new Set(e.unverified.map((u) => u.label)));
  return (
    <section className="library-card" aria-label={p.name || p.id}>
      <h4>
        {title}{" "}
        {!e.builtin && <span className="badge">{fromAi ? "yours, from an AI chat" : "yours"}</span>}
      </h4>
      <p className="muted small place-status">
        <strong>{libraryStatus(e)}</strong> · Covers: {coversText(p, missing)}
      </p>
      {labels.length > 0 && <p className="warn">To fill in: {labels.join(", ")}</p>}
      {(e.disputed ?? []).length > 0 && (
        <ul className="warn">
          {e.disputed!.map((d) => {
            const t = disputedText(p, d);
            return (
              <li key={d.path}>
                <strong>{d.label}</strong>: {t.text}{" "}
                {t.url && (
                  <a href={t.url} target="_blank" rel="noreferrer noopener">
                    Source ↗
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {messbetragMissing(p) && (
        <p className="warn">
          Grundsteuermessbetrag not entered: property tax for a home here is unknown (enter it on
          the plan&apos;s copy of the place, or on your own copy here).
        </p>
      )}
      <div className="actions library-actions">
        {plan !== null && (
          <a className="button primary use-in-plan" href={addToPlanHref(plan, p.id)}>
            Use in my plan
          </a>
        )}
        <button
          type="button"
          className="secondary"
          disabled={copy.isPending}
          onClick={() => copy.mutate()}
        >
          Make my copy
        </button>
        {!e.builtin && (
          <>
            <a className="button secondary" href={placesHref({ plan, edit: p.id })}>
              Edit
            </a>
            <details className="place-menu" ref={menu}>
              <summary aria-label={`More actions for ${title}`}>⋯</summary>
              <div className="place-menu-items">
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    menu.current?.removeAttribute("open");
                    const ask = `Delete ${title}? Plans that use it keep their own copy.`;
                    if (window.confirm(ask)) remove.mutate();
                  }}
                >
                  Delete
                </button>
              </div>
            </details>
          </>
        )}
      </div>
      {(copy.error ?? remove.error) && (
        <p role="alert" className="error">
          {(copy.error ?? remove.error)?.message}
        </p>
      )}
      {e.assumptions.length > 0 && (
        <details>
          <summary>Assumptions ({e.assumptions.length})</summary>
          <ul className="muted">
            {e.assumptions.map((a) => (
              <li key={a}>Assumption: {a}</li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary>Values and sources</summary>
        <Sources profile={p} />
      </details>
    </section>
  );
}

const matches = (e: LocationEntry, q: string) => {
  const t = q.trim().toLowerCase();
  return !t || `${placeTitle(e.profile)} ${e.profile.id}`.toLowerCase().includes(t);
};

/** The library (locations-ui.md §2.5): ready places, then the user's, then "Can't find it?". */
function Library({ plan }: { plan: number | null }) {
  const list = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const [q, setQ] = useState("");
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (list.isPending) return <p>Loading places…</p>;
  if (list.error)
    return (
      <p role="alert" className="error">
        {list.error.message}
      </p>
    );
  const taken = list.data.map((e) => e.profile.id);
  const card = (e: LocationEntry) => (
    <LibraryCard key={e.profile.id} entry={e} plan={plan} taken={taken} onDeleted={setNote} />
  );
  const ready = list.data.filter((e) => e.builtin && matches(e, q));
  const mine = list.data.filter((e) => !e.builtin && matches(e, q));
  return (
    <div className="places-library">
      <p className="help">
        Ready-made places with their tax and health rules, each value linked to its source. US
        federal tax is always computed on top. A plan keeps its own copy of each place it uses.
      </p>
      <input
        type="search"
        className="place-search"
        aria-label="Search places"
        placeholder="Search places…"
        value={q}
        onChange={(ev) => setQ(ev.target.value)}
      />
      {note && (
        <p role="status" className="muted">
          {note}
        </p>
      )}
      <section aria-label="Ready-made places">
        <h3>Ready-made places</h3>
        {ready.length ? ready.map(card) : <p className="muted">No ready-made place matches.</p>}
      </section>
      <section aria-label="Your places">
        <h3>Your places</h3>
        {mine.length ? (
          mine.map(card)
        ) : (
          <p className="muted">
            {q.trim() ? "None of your places matches." : "None yet: make a copy or ask an AI chat."}
          </p>
        )}
      </section>
      <section aria-label="Can't find your place?">
        <h3>Can&apos;t find your place?</h3>
        <p className="help">
          Make one per country, per US state, or per city only when the city has its own income tax
          or its costs are quite different.
        </p>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setAsking(true)}>
            Ask an AI chat to draft it
          </button>
          <a href={placesHref({ plan, edit: "new" })}>Build one by hand (advanced)</a>
        </div>
      </section>
      {asking && (
        <Drawer title="Ask an AI chat" onClose={() => setAsking(false)}>
          <AddPlacePanel
            plan={plan}
            onClose={() => setAsking(false)}
            onSaved={(text) => {
              setAsking(false);
              setNote(text);
            }}
          />
        </Drawer>
      )}
    </div>
  );
}

function Editor({
  initial,
  isNew,
  back,
}: {
  initial: LocationProfile;
  isNew: boolean;
  /** Where Save and Cancel go (the library). */
  back: string;
}) {
  const client = useQueryClient();
  const [start] = useState(() => JSON.stringify(initial, null, 2));
  const [text, setText] = useState(start);
  const [parseError, setParseError] = useState<string | null>(null);
  const done = useRef(false);
  const dirty = text !== start;
  // Leaving with unsaved text asks first: links and Back (App's router), and closing the tab.
  useEffect(() => {
    if (!dirty) return;
    setLeaveGuard(
      () => done.current || window.confirm("Leave without saving? Your changes to this place go."),
    );
    const unload = (ev: BeforeUnloadEvent) => {
      if (!done.current) ev.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      setLeaveGuard(null);
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty]);
  // The structured fields edit the JSON; they are hidden while the JSON does not parse.
  let current: LocationProfile | null;
  try {
    current = JSON.parse(text) as LocationProfile;
  } catch {
    current = null;
  }
  const save = useMutation({
    mutationFn: (p: LocationProfile) => (isNew ? createLocation(p) : updateLocation(p)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["locations"] });
      done.current = true;
      window.location.hash = back;
    },
  });
  return (
    <form
      aria-label="Edit place"
      onSubmit={(e) => {
        e.preventDefault();
        try {
          const p = JSON.parse(text) as LocationProfile;
          setParseError(null);
          save.mutate(p);
        } catch {
          setParseError("Not valid JSON.");
        }
      }}
    >
      <p className="help">
        Every tax value is {"{value, source, verified}"} or {'{value: null, todo: "TODO(verify)…"}'}
        . A null value blocks only the runs that need it, so leave a value null rather than guess. A
        value you supply yourself uses a source starting &quot;Provided by …&quot;; add{" "}
        {'"estimate": true'} for an editable default. Values from an AI chat say
        &quot;unverified&quot; in their source: replace it once you have checked the official page.
        Percentages are fractions (0.05 = 5%); amounts are in the place&apos;s currency.
      </p>
      {current && (
        <ProfileFacts
          profile={current}
          onChange={(p) => {
            setText(JSON.stringify(p, null, 2));
            setParseError(null);
          }}
        />
      )}
      <details className="fold" open>
        <summary>Edit all values (JSON)</summary>
        <textarea
          aria-label="Place JSON"
          rows={24}
          cols={100}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </details>
      <div className="actions">
        <button type="submit" disabled={save.isPending}>
          {isNew ? "Create place" : "Save place"}
        </button>
        <a className="button secondary" href={back}>
          Cancel
        </a>
      </div>
      {(parseError ?? save.error) && (
        <p role="alert" className="error">
          {parseError ?? save.error?.message}
        </p>
      )}
    </form>
  );
}

const BLANK: LocationProfile = {
  id: "my-place",
  name: "My place",
  country: "US",
  currency: "USD",
  us_resident: true,
  fpl_area: "contiguous_48_and_dc",
  medicaid_expansion: { value: null, todo: "TODO(verify) Medicaid expansion" },
  local_tax: null,
  health: { kind: "us_cliffs" },
};

/** `#/places/<id>/edit`: the JSON editor for one of the user's places ("new": by hand). */
function PlaceEditor({ id, plan }: { id: string; plan: number | null }) {
  const list = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const back = placesHref({ plan });
  if (list.isPending) return <p>Loading places…</p>;
  if (list.error)
    return (
      <p role="alert" className="error">
        {list.error.message}
      </p>
    );
  const taken = list.data.map((e) => e.profile.id);
  if (id === "new") {
    const blank = { ...BLANK, id: freeId(BLANK.id, taken) };
    return <Editor initial={blank} isNew back={back} />;
  }
  const entry = list.data.find((e) => e.profile.id === id);
  if (!entry) return <p className="warn">This place is not in the library any more.</p>;
  if (entry.builtin)
    return (
      <p className="help">
        {placeTitle(entry.profile)} is a ready-made place and cannot be changed. Use &quot;Make my
        copy&quot; in the <a href={back}>Places library</a> to change a copy of it.
      </p>
    );
  return <Editor initial={entry.profile} isNew={false} back={back} />;
}

/** The Places library page and its JSON editor route. Opened from a plan (`?plan=`), the back
 * link names the plan and each place offers "Use in my plan". */
export default function LocationsPage({ route }: { route: PlacesRoute }) {
  const plan = useQuery({
    queryKey: ["plan", route.plan],
    queryFn: () => getPlan(route.plan!),
    enabled: route.plan !== null,
  });
  const backToPlan =
    route.plan === null
      ? null
      : {
          href: `#/plans/${route.plan}?in=locations`,
          text: plan.data ? `← Back to “${plan.data.name}”` : "← Back to the plan",
        };
  return (
    <>
      <nav>
        {route.edit !== null ? (
          <a href={placesHref({ plan: route.plan })}>← Places library</a>
        ) : backToPlan ? (
          <a href={backToPlan.href}>{backToPlan.text}</a>
        ) : (
          <a href="#/">← All plans</a>
        )}
      </nav>
      <h2 className="page-title">
        {route.edit === null
          ? "Places library"
          : route.edit === "new"
            ? "Build a place"
            : "Edit a place"}
      </h2>
      {route.edit === null ? (
        <Library plan={route.plan} />
      ) : (
        <PlaceEditor id={route.edit} plan={route.plan} />
      )}
    </>
  );
}
